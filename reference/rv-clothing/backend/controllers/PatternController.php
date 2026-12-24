<?php
declare(strict_types=1);

/**
 * Patterns (docs/SCHOOL-PRODUCTION-PLAN.md §3): a pattern is a record of its own — the school, the garment it makes,
 * the fabric it is cut from, the sizes it is made in (with the size group each size's consumption is set for), and
 * its class groups: which classes wear it, boys / girls / both, and the sizes those classes take.
 *
 *   GET  /patterns?school_id=&item_id=&status=active|inactive|all&search=
 *   GET  /patterns/{id}
 *   POST /patterns               (Idempotency-Key)
 *   PUT  /patterns/{id}          { …, version }
 *
 * Consumption is kept on the cutting standards (boms) with pattern_id: a row for a size group ("11–13") or for a
 * size, with the wastage % and the "already included" switch. Saving a pattern with `consumption` writes a new
 * version only of the rows that changed; rows for groups or sizes no longer used are retired.
 */
class PatternController
{
    private const SORT = ['name' => 'p.name', 'code' => 'p.code', 'school' => 's.name', 'garment' => 'i.name', 'priority' => 'p.priority'];

    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $status = (string)$request->query('status', 'active');
        if ($status === 'active') $where .= ' AND p.is_active = 1';
        elseif ($status === 'inactive') $where .= ' AND p.is_active = 0';
        if ($sid = (int)$request->query('school_id', 0)) { $where .= ' AND (p.school_id = ? OR p.school_id IS NULL)'; $params[] = $sid; }
        if ($iid = (int)$request->query('item_id', 0)) { $where .= ' AND p.item_id = ?'; $params[] = $iid; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (p.code LIKE ? OR p.name LIKE ? OR i.name LIKE ? OR s.name LIKE ?)'; array_push($params, ...array_fill(0, 4, "%$search%")); }
        [$rows, $pg] = ListQuery::run($request,
            "p.*, i.name AS item_name, i.sku AS item_sku, i.wearer AS item_wearer, s.name AS school_name, " . self::fabricLabelSql() . " AS fabric_label,
             (SELECT COUNT(*) FROM pattern_sizes ps WHERE ps.pattern_id = p.id) AS size_count,
             (SELECT GROUP_CONCAT(g.label ORDER BY g.sort, g.id SEPARATOR ' · ') FROM pattern_groups g WHERE g.pattern_id = p.id) AS groups_text,
             (SELECT COUNT(*) FROM boms b WHERE b.pattern_id = p.id AND b.status = 'active') AS consumption_rows",
            'FROM patterns p JOIN items i ON i.id = p.item_id LEFT JOIN schools s ON s.id = p.school_id' . $where,
            $params, self::SORT, 'name');
        $c = Database::fetch('SELECT SUM(is_active = 1) AS a, SUM(is_active = 0) AS n FROM patterns');
        Response::paginated(Cast::rows($rows, ['sets_per_student'], ['is_active'], ['school_id', 'item_id', 'fabric_variant_id', 'priority', 'size_count', 'consumption_rows']), $pg, 200,
            ['summary' => ['counts' => ['active' => (int)$c['a'], 'inactive' => (int)$c['n']]]]);
    }

    public function show(Request $request): void
    {
        Response::success(self::load((int)$request->param('id')));
    }

    public function store(Request $request): void
    {
        $data = self::read($request->body());
        Idempotency::run($request, 'patterns.create', function () use ($request, $data) {
            $h = $data['header'] + ['created_by' => (int)$request->user['user_id']];
            self::assertUniqueCode($h, null);
            $id = Database::insert('patterns', $h);
            self::writeSizes($id, $data['sizes']);
            self::writeGroups($id, $data['groups']);
            if ($data['consumption']) self::writeConsumption($request, $id, $data['consumption']);
            Audit::log($request, 'pattern_created', 'patterns', $id, null, ['code' => $h['code'], 'name' => $h['name']]);
            return [self::load($id), 'Pattern ' . $h['code'] . ' saved', 201];
        }, true);
    }

    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $data = self::read($request->body());
        $loaded = EditVersion::from($request->body());
        $row = Database::transaction(function () use ($request, $id, $data, $loaded) {
            $old = Database::fetch('SELECT * FROM patterns WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Pattern');
            EditVersion::assert($old, $loaded, 'Pattern ' . $old['code']);
            $h = $data['header'];
            if (!$data['has_notes']) unset($h['notes']);
            if ((int)$h['item_id'] !== (int)$old['item_id'] && Database::value("SELECT 1 FROM plan_lines WHERE pattern_id = ? LIMIT 1", [$id])) {
                throw AppException::businessRule('A school job card already uses this pattern, so its garment cannot change. Make a new pattern instead.');
            }
            // AN-15: Keep pattern header fabric aligned with its active component-1 cutting standard.
            if ($h['fabric_variant_id'] !== null && ($data['consumption'] === null || !$data['consumption']['rows'])) {
                $mismatchFab = Database::value(
                    "SELECT input_variant_id FROM boms WHERE pattern_id = ? AND status = 'active' AND component_no = 1 AND input_variant_id <> ? ORDER BY id DESC LIMIT 1",
                    [$id, (int)$h['fabric_variant_id']]
                );
                if ($mismatchFab) {
                    $newLabel = Stock::variant((int)$h['fabric_variant_id'])['label'];
                    $bomLabel = Stock::variant((int)$mismatchFab)['label'];
                    throw AppException::validation([
                        'fabric_variant_id' => "This pattern's active cutting standard buys {$bomLabel}, not {$newLabel}. Update its cutting standard fabric or save consumption rows together.",
                    ]);
                }
            }
            self::assertUniqueCode($h, $id);
            EditVersion::update('patterns', $h, $id, (int)$old['version'], 'Pattern ' . $old['code']);
            self::writeSizes($id, $data['sizes']);
            self::writeGroups($id, $data['groups']);
            if ($data['consumption']) self::writeConsumption($request, $id, $data['consumption']);
            // The code and name travel with the standard rows (the Cut Planner and job cards show them).
            Database::execute("UPDATE boms SET pattern_code = ?, pattern_name = ? WHERE pattern_id = ? AND status = 'active'", [$h['code'], $h['name'], $id]);
            Audit::log($request, 'pattern_changed', 'patterns', $id, ['code' => $old['code'], 'name' => $old['name'], 'active' => $old['is_active']], ['code' => $h['code'], 'name' => $h['name'], 'active' => $h['is_active']]);
            return self::load($id);
        });
        Response::success($row, 'Pattern saved');
    }

    // POST /patterns/{id}/duplicate { code?, name?, school_id?, notes? } (Idempotency-Key)
    public function duplicate(Request $request): void
    {
        $srcId = (int)$request->param('id');
        $in = new Input($request->body());
        $codeIn = $in->str('code', false, 30, 'Pattern code');
        $nameIn = $in->str('name', false, 80, 'Pattern name');
        $hasSchool = $in->has('school_id');
        $schoolIn = $in->int('school_id', false, 1);
        $hasNotes = $in->has('notes');
        $notesIn = $in->str('notes', false, 255, 'Notes');
        $in->done();
        Idempotency::run($request, 'patterns.duplicate', function () use ($request, $srcId, $codeIn, $nameIn, $hasSchool, $schoolIn, $hasNotes, $notesIn) {
            $src = Database::fetch('SELECT * FROM patterns WHERE id = ?', [$srcId]);
            if (!$src) throw AppException::notFound('Pattern');
            $schoolId = $hasSchool ? $schoolIn : ($src['school_id'] !== null ? (int)$src['school_id'] : null);
            if ($schoolId && !Database::value('SELECT 1 FROM schools WHERE id = ?', [$schoolId])) {
                throw AppException::validation(['school_id' => 'School not found']);
            }
            $srcItem = Database::fetch('SELECT name, school_id FROM items WHERE id = ?', [(int)$src['item_id']]);
            if ($srcItem && $srcItem['school_id'] !== null && $schoolId !== null && (int)$srcItem['school_id'] !== $schoolId) {
                $ownerSchool = (string)Database::value('SELECT name FROM schools WHERE id = ?', [(int)$srcItem['school_id']]);
                throw AppException::validation(['school_id' => $srcItem['name'] . ' belongs to ' . ($ownerSchool !== '' ? $ownerSchool : 'another school') . ', not this school.']);
            }
            $code = $codeIn !== null && trim($codeIn) !== '' ? strtoupper(trim($codeIn)) : self::nextCopyCode((int)$src['item_id'], $schoolId, (string)$src['code']);
            $name = $nameIn !== null && trim($nameIn) !== '' ? trim($nameIn) : mb_substr($src['name'] . ' (Copy)', 0, 80);
            $notes = $hasNotes ? $notesIn : $src['notes'];
            $h = [
                'code' => $code, 'name' => $name, 'school_id' => $schoolId, 'item_id' => (int)$src['item_id'],
                'fabric_variant_id' => $src['fabric_variant_id'] !== null ? (int)$src['fabric_variant_id'] : null,
                'sets_per_student' => (float)$src['sets_per_student'], 'priority' => (int)$src['priority'],
                'notes' => $notes, 'copied_from_pattern_id' => $srcId, 'is_active' => 1, 'created_by' => (int)$request->user['user_id'],
            ];
            self::assertUniqueCode($h, null);
            $newId = Database::insert('patterns', $h);
            foreach (Database::fetchAll('SELECT variant_id, size_group, sort FROM pattern_sizes WHERE pattern_id = ?', [$srcId]) as $ps) {
                Database::insert('pattern_sizes', ['pattern_id' => $newId, 'variant_id' => (int)$ps['variant_id'], 'size_group' => $ps['size_group'], 'sort' => (int)$ps['sort']]);
            }
            foreach (Database::fetchAll('SELECT * FROM pattern_groups WHERE pattern_id = ? ORDER BY sort, id', [$srcId]) as $g) {
                $newGid = Database::insert('pattern_groups', ['pattern_id' => $newId, 'label' => $g['label'], 'classes' => $g['classes'], 'gender' => $g['gender'], 'sort' => (int)$g['sort']]);
                foreach (Database::fetchColumn('SELECT variant_id FROM pattern_group_sizes WHERE group_id = ?', [(int)$g['id']]) as $vid) {
                    Database::insert('pattern_group_sizes', ['group_id' => $newGid, 'variant_id' => (int)$vid]);
                }
            }
            // Clone active BOM rows & slabs as fresh v1 rows on the duplicate without touching source versions.
            foreach (Database::fetchAll("SELECT * FROM boms WHERE pattern_id = ? AND status = 'active' ORDER BY component_no, id", [$srcId]) as $b) {
                $slabs = BomController::slabsOf((int)$b['id']);
                $data = BomController::validate([
                    'bom_type' => $b['bom_type'], 'output_item_id' => (int)$b['output_item_id'], 'size' => $b['size'], 'size_group' => $b['size_group'],
                    'school_id' => $schoolId, 'input_variant_id' => (int)$b['input_variant_id'], 'metres_per_pc' => (float)$b['metres_per_pc'],
                    'wastage_pct' => (float)$b['wastage_pct'], 'wastage_included' => (bool)$b['wastage_included'], 'other_materials' => $b['other_materials'],
                    'effective_from' => date('Y-m-d'), 'pattern_id' => $newId, 'notes' => $b['notes'], 'slabs' => $slabs,
                    'component_no' => (int)$b['component_no'], 'component' => $b['component'],
                ]);
                BomController::createVersion($request, $data, null);
            }
            Audit::log($request, 'pattern_duplicated', 'patterns', $newId, ['source_id' => $srcId, 'source_code' => $src['code']], ['code' => $code, 'name' => $name, 'school_id' => $schoolId]);
            return [self::load($newId), 'Pattern ' . $code . ' created from ' . $src['code'], 201];
        }, true);
    }

    private static function nextCopyCode(int $itemId, ?int $schoolId, string $baseCode): string
    {
        $prefix = mb_substr($baseCode, 0, 23);
        for ($i = 1; $i <= 99; $i++) {
            $suffix = $i === 1 ? '-COPY' : "-COPY$i";
            $candidate = mb_substr($prefix, 0, 30 - strlen($suffix)) . $suffix;
            if (!Database::value('SELECT 1 FROM patterns WHERE item_id = ? AND school_id <=> ? AND code = ? LIMIT 1', [$itemId, $schoolId, $candidate])) {
                return $candidate;
            }
        }
        return mb_substr($baseCode, 0, 20) . '-' . substr(uniqid('', true), -6);
    }

    /**
     * The pattern a cutting standard names (BomController::saveStandard): by id, else by garment, school and code
     * (made the first time a new code is saved, with every size of the garment). Null when nothing is named.
     */
    public static function resolve(Request $request, ?int $patternId, int $itemId, ?int $schoolId, ?string $code, ?string $name, int $fabricId): ?array
    {
        if ($patternId) {
            $p = Database::fetch('SELECT * FROM patterns WHERE id = ?', [$patternId]);
            if (!$p) throw AppException::validation(['pattern_id' => 'Pattern not found']);
            if ((int)$p['item_id'] !== $itemId) throw AppException::validation(['pattern_id' => 'The pattern makes another garment']);
            return $p;
        }
        $code = $code !== null && trim($code) !== '' ? trim($code) : null;
        $name = $name !== null && trim($name) !== '' ? trim($name) : null;
        if ($code === null && $name === null) return null;
        $key = mb_substr($code ?? $name, 0, 30);
        $p = Database::fetch('SELECT * FROM patterns WHERE item_id = ? AND school_id <=> ? AND code = ? ORDER BY is_active DESC, id LIMIT 1', [$itemId, $schoolId, $key]);
        if ($p) {
            if ($name !== null && $name !== $p['name']) {
                Database::execute('UPDATE patterns SET name = ?, version = version + 1 WHERE id = ?', [$name, (int)$p['id']]);
                $p['name'] = $name;
            }
            return $p;
        }
        $id = Database::insert('patterns', ['code' => $key, 'name' => mb_substr($name ?? $code, 0, 80), 'school_id' => $schoolId, 'item_id' => $itemId,
            'fabric_variant_id' => $fabricId, 'created_by' => (int)$request->user['user_id']]);
        foreach (Database::fetchAll('SELECT id, sort_order FROM item_variants WHERE item_id = ? AND is_active = 1', [$itemId]) as $v) {
            Database::insert('pattern_sizes', ['pattern_id' => $id, 'variant_id' => (int)$v['id'], 'sort' => (int)$v['sort_order']]);
        }
        Audit::log($request, 'pattern_created', 'patterns', $id, null, ['code' => $key, 'from' => 'cutting standard']);
        return Database::fetch('SELECT * FROM patterns WHERE id = ?', [$id]);
    }

    /** The whole pattern: sizes (every size of the garment, with whether the pattern uses it), groups, consumption. */
    public static function load(int $id): array
    {
        $p = Database::fetch("SELECT p.*, i.name AS item_name, i.sku AS item_sku, i.item_type, i.wearer AS item_wearer, i.school_id AS item_school_id, i.class_range AS item_class_range, s.name AS school_name, " . self::fabricLabelSql() . " AS fabric_label,
                                     cp.code AS copied_from_code, cp.name AS copied_from_name
                                FROM patterns p JOIN items i ON i.id = p.item_id LEFT JOIN schools s ON s.id = p.school_id
                                LEFT JOIN patterns cp ON cp.id = p.copied_from_pattern_id WHERE p.id = ?", [$id]);
        if (!$p) throw AppException::notFound('Pattern');
        $schoolId = $p['school_id'] !== null ? (int)$p['school_id'] : null;
        $in = [];
        foreach (Database::fetchAll('SELECT variant_id, size_group FROM pattern_sizes WHERE pattern_id = ?', [$id]) as $r) $in[(int)$r['variant_id']] = $r['size_group'];
        $sizes = [];
        foreach (Database::fetchAll('SELECT id, size, variant_sku, is_active FROM item_variants WHERE item_id = ? ORDER BY sort_order, id', [(int)$p['item_id']]) as $v) {
            $vid = (int)$v['id'];
            if (!(int)$v['is_active'] && !array_key_exists($vid, $in)) continue;
            $bom = array_key_exists($vid, $in) ? BomController::activeFor((int)$p['item_id'], $v['size'], $schoolId, $id) : null;
            $own = $bom && $bom['pattern_id'] !== null && (int)$bom['pattern_id'] === $id;
            $sizes[] = [
                'variant_id' => $vid, 'size' => $v['size'], 'variant_sku' => $v['variant_sku'], 'in_pattern' => array_key_exists($vid, $in), 'size_group' => $in[$vid] ?? null,
                'bom_id' => $bom ? (int)$bom['id'] : null, 'from' => $bom ? ($own ? ($bom['size_group'] !== null ? 'group' : ($bom['size'] !== null ? 'size' : 'all')) : 'standard') : null,
                'metres_per_pc' => $bom ? (float)$bom['metres_per_pc'] : null, 'wastage_pct' => $bom ? (float)$bom['wastage_pct'] : null,
                'wastage_included' => $bom ? (bool)$bom['wastage_included'] : null, 'per_pc' => $bom ? round((float)$bom['metres_per_pc'] * (1 + BomController::effectiveWastage($bom) / 100), 4) : null,
                'slabs' => $bom ? BomController::slabsOf((int)$bom['id']) : [],
            ];
        }
        $groups = [];
        foreach (Database::fetchAll('SELECT * FROM pattern_groups WHERE pattern_id = ? ORDER BY sort, id', [$id]) as $g) {
            $classes = array_values(array_filter(explode(',', (string)$g['classes']), fn($c) => $c !== ''));
            $groups[] = [
                'id' => (int)$g['id'], 'label' => $g['label'], 'classes' => $classes, 'classes_text' => ClassLabels::text($classes), 'gender' => $g['gender'],
                'variant_ids' => array_map('intval', Database::fetchColumn('SELECT gs.variant_id FROM pattern_group_sizes gs JOIN item_variants v ON v.id = gs.variant_id WHERE gs.group_id = ? ORDER BY v.sort_order, v.id', [(int)$g['id']])),
            ];
        }
        $rows = Cast::rows(Database::fetchAll("SELECT id, size, size_group, metres_per_pc, wastage_pct, wastage_included, version_no, effective_from FROM boms
                                                WHERE pattern_id = ? AND status = 'active' AND component_no = 1 ORDER BY (size_group IS NULL), size_group, size", [$id]),
            ['metres_per_pc', 'wastage_pct'], ['wastage_included'], ['version_no']);
        foreach ($rows as &$r) $r['slabs'] = BomController::slabsOf((int)$r['id']);
        unset($r);
        $first = $rows[0] ?? null;
        $fabricMismatch = null;
        if ($p['fabric_variant_id'] !== null) {
            $patFabId = (int)$p['fabric_variant_id'];
            $bomFabId = Database::value(
                "SELECT input_variant_id FROM boms WHERE pattern_id = ? AND status = 'active' AND component_no = 1 AND input_variant_id <> ? ORDER BY id DESC LIMIT 1",
                [$id, $patFabId]
            );
            if ($bomFabId) {
                $patLabel = (string)($p['fabric_label'] ?: Stock::variant($patFabId)['label']);
                $bomLabel = Stock::variant((int)$bomFabId)['label'];
                $fabricMismatch = [
                    'pattern_fabric_id' => $patFabId,
                    'pattern_fabric_label' => $patLabel,
                    'standard_fabric_id' => (int)$bomFabId,
                    'standard_fabric_label' => $bomLabel,
                    'message' => "Pattern says {$patLabel}, its cutting standard buys {$bomLabel}.",
                ];
            }
        }
        $out = Cast::row($p, ['sets_per_student'], ['is_active'], ['school_id', 'item_id', 'item_school_id', 'fabric_variant_id', 'priority', 'copied_from_pattern_id']);
        $out += [
            'sizes' => $sizes, 'groups' => $groups, 'consumption' => $rows, 'fabric_mismatch' => $fabricMismatch,
            'wastage_pct' => $first ? $first['wastage_pct'] : 0.0, 'wastage_included' => $first ? $first['wastage_included'] : false,
            'used_by_plans' => array_map(fn($r) => ['id' => (int)$r['id'], 'plan_no' => $r['plan_no'], 'status' => $r['status']], Database::fetchAll(
                "SELECT DISTINCT sp.id, sp.plan_no, sp.status FROM plan_patterns pp JOIN school_production_plans sp ON sp.id = pp.plan_id WHERE pp.pattern_id = ? AND sp.status <> 'cancelled' ORDER BY sp.id DESC LIMIT 20", [$id])),
        ];
        return $out;
    }

    // ── Reading and writing ─────────────────────────────────────────────────

    /** @return array{header: array, has_notes: bool, sizes: array, groups: array, consumption: ?array} */
    private static function read(array $body): array
    {
        $in = new Input($body);
        $hasNotes = $in->has('notes');
        $h = [
            'code'              => $in->str('code', true, 30, 'Pattern code'),
            'name'              => $in->str('name', true, 80, 'Pattern name'),
            'school_id'         => $in->int('school_id', false, 1),
            'item_id'           => $in->int('item_id', true, 1, PHP_INT_MAX, 'Garment'),
            'fabric_variant_id' => $in->int('fabric_variant_id', false, 1),
            'sets_per_student'  => $in->num('sets_per_student', false, 0, 20, 'Sets per student') ?? 1.0,
            'priority'          => $in->int('priority', false, 1, 999, 'Priority') ?? 100,
            'notes'             => $in->str('notes', false, 255),
            'is_active'         => $in->bool('is_active', true) ? 1 : 0,
        ];
        $sizeRows = $in->rows('sizes', false, 80, 'size');
        $groupRows = $in->rows('groups', false, 40, 'class group');
        $cons = $in->raw('consumption');
        $in->done();
        if ($h['code'] !== null) $h['code'] = strtoupper(trim($h['code']));
        $item = Database::fetch('SELECT id, item_type, name, wearer, school_id, class_range FROM items WHERE id = ?', [$h['item_id']]);
        if (!$item || !in_array($item['item_type'], ['garment', 'cut_kit'], true)) throw AppException::validation(['item_id' => 'Choose a uniform or a cut-piece item']);
        if ($h['school_id'] && !Database::value('SELECT 1 FROM schools WHERE id = ?', [$h['school_id']])) throw AppException::validation(['school_id' => 'School not found']);
        if ($item['school_id'] !== null && $h['school_id'] !== null && (int)$item['school_id'] !== (int)$h['school_id']) {
            $ownerSchool = (string)Database::value('SELECT name FROM schools WHERE id = ?', [(int)$item['school_id']]);
            throw AppException::validation(['school_id' => $item['name'] . ' belongs to ' . ($ownerSchool !== '' ? $ownerSchool : 'another school') . ', not this school.']);
        }
        if ($h['fabric_variant_id'] && Stock::variant($h['fabric_variant_id'])['item_type'] !== 'fabric') throw AppException::validation(['fabric_variant_id' => 'Choose a fabric']);
        $variants = [];
        foreach (Database::fetchAll('SELECT id, size FROM item_variants WHERE item_id = ?', [$h['item_id']]) as $v) $variants[(int)$v['id']] = $v['size'];

        // Sizes: the ones the pattern is made in, each with its size group. None given = every active size.
        $sizes = [];
        foreach ($sizeRows as $i => $r) {
            $vid = (int)($r['variant_id'] ?? 0);
            if (!isset($variants[$vid])) throw AppException::validation(["sizes.$i" => 'That size is not a size of ' . $item['name']]);
            $grp = isset($r['size_group']) ? trim((string)$r['size_group']) : '';
            if (mb_strlen($grp) > 30) throw AppException::validation(["sizes.$i" => 'A size group name can be at most 30 characters']);
            $sizes[$vid] = $grp !== '' ? $grp : null;
        }
        if (!$sizes) foreach (Database::fetchAll('SELECT id FROM item_variants WHERE item_id = ? AND is_active = 1', [$h['item_id']]) as $v) $sizes[(int)$v['id']] = null;

        // Class groups: classes, boys / girls / both, sizes (of the pattern's sizes). One class and gender in one group only.
        $wearerDefault = ProductionPlans::defaultGenderForWearer($item['wearer'] ?? null);
        $wearerForced = ProductionPlans::wearerGender($item['wearer'] ?? null);
        $groups = [];
        $taken = [];
        foreach ($groupRows as $i => $r) {
            $gi = new Input($r);
            $g = [
                'id' => $gi->int('id', false, 1), 'label' => $gi->str('label', false, 60, 'Group name'),
                'classes_raw' => $gi->raw('classes'), 'gender' => $gi->enum('gender', ['boys', 'girls', 'both'], false, $wearerDefault),
                'variant_ids' => $gi->ids('variant_ids', false, 80, 'Sizes'),
            ];
            $gi->done();
            if ($wearerForced !== null && $g['gender'] !== $wearerForced) {
                $msg = $wearerForced === 'boys'
                    ? $item['name'] . " is a boys' garment, so this class group is for boys only."
                    : $item['name'] . " is a girls' garment, so this class group is for girls only.";
                throw AppException::validation(["groups.$i.gender" => $msg]);
            }
            $classes = is_array($g['classes_raw'])
                ? ClassLabels::sort(array_values(array_unique(array_filter(array_map(fn($c) => ClassLabels::normalise((string)$c), $g['classes_raw']), fn($c) => $c !== ''))))
                : ClassLabels::expand((string)($g['classes_raw'] ?? ''));
            if (!$classes) throw AppException::validation(["groups.$i.classes" => 'Say which classes wear it, e.g. LKG-UKG or 1-3']);
            if (!$g['variant_ids']) throw AppException::validation(["groups.$i.variant_ids" => 'Choose the sizes these classes take']);
            foreach ($g['variant_ids'] as $vid) {
                if (!isset($variants[$vid])) throw AppException::validation(["groups.$i.variant_ids" => 'That size is not a size of ' . $item['name']]);
                if (!array_key_exists($vid, $sizes)) throw AppException::validation(["groups.$i.variant_ids" => 'Size ' . $variants[$vid] . ' is not one of the pattern\'s sizes']);
            }
            foreach ($classes as $c) {
                foreach ($g['gender'] === 'both' ? ['boys', 'girls'] : [$g['gender']] as $sex) {
                    if (isset($taken["$c|$sex"])) throw AppException::validation(["groups.$i.classes" => 'Class ' . ClassLabels::show($c) . " $sex is already in the group \"" . $taken["$c|$sex"] . '". A class wears one size range of a pattern.']);
                    $taken["$c|$sex"] = $g['label'] ?: ClassLabels::text($classes);
                }
            }
            $groups[] = ['id' => $g['id'], 'label' => $g['label'] ?: 'Classes ' . ClassLabels::text($classes), 'classes' => $classes, 'gender' => $g['gender'], 'variant_ids' => array_values(array_unique($g['variant_ids']))];
        }

        // Consumption (optional): { effective_from?, wastage_pct?, wastage_included?, rows: [{ size_group | variant_id, metres_per_pc, slabs? }] }
        $consumption = null;
        if (is_array($cons) && isset($cons['rows'])) {
            $ci = new Input($cons);
            $consumption = [
                'effective_from' => $ci->date('effective_from', false, 'Effective from') ?? date('Y-m-d'),
                'wastage_pct' => $ci->num('wastage_pct', false, 0, 100, 'Waste %') ?? 0.0,
                'wastage_included' => $ci->bool('wastage_included', false),
                'rows' => [],
            ];
            $crows = $ci->rows('rows', false, 80, 'consumption row');
            $ci->done();
            if (!$h['fabric_variant_id']) throw AppException::validation(['fabric_variant_id' => 'Choose the fabric the pattern is cut from']);
            $groupsOfSizes = array_unique(array_filter(array_values($sizes), fn($x) => $x !== null));
            foreach ($crows as $i => $r) {
                $ri = new Input($r);
                $m = $ri->num('metres_per_pc', false, 0, 1000, 'Metres');
                $grp = $ri->str('size_group', false, 30, 'Size group');
                $vid = $ri->int('variant_id', false, 1);
                $hasSlabs = $ri->has('slabs');
                $slabs = $hasSlabs ? $ri->rows('slabs', false, 10, 'slab') : null;
                $ri->done();
                if (!$m) continue;
                if ($grp !== null && $grp !== '') {
                    if (!in_array($grp, $groupsOfSizes, true)) throw AppException::validation(["consumption.rows.$i" => "No size is in the size group \"$grp\""]);
                    $consumption['rows']["g:$grp"] = ['size_group' => $grp, 'size' => null, 'metres_per_pc' => $m, 'has_slabs' => $hasSlabs, 'slabs' => $slabs];
                } elseif ($vid) {
                    if (!array_key_exists($vid, $sizes)) throw AppException::validation(["consumption.rows.$i" => 'That size is not one of the pattern\'s sizes']);
                    if ($sizes[$vid] !== null) throw AppException::validation(["consumption.rows.$i" => 'Size ' . $variants[$vid] . ' is in the size group "' . $sizes[$vid] . '": set the group\'s metres']);
                    $consumption['rows']["s:$vid"] = ['size_group' => null, 'size' => $variants[$vid], 'metres_per_pc' => $m, 'has_slabs' => $hasSlabs, 'slabs' => $slabs];
                } else {
                    throw AppException::validation(["consumption.rows.$i" => 'Say which size or size group the metres are for']);
                }
            }
        }
        return ['header' => $h, 'has_notes' => $hasNotes, 'sizes' => $sizes, 'groups' => $groups, 'consumption' => $consumption];
    }

    private static function assertUniqueCode(array $h, ?int $exceptId): void
    {
        $dup = Database::value('SELECT id FROM patterns WHERE item_id = ? AND school_id <=> ? AND code = ? AND id <> ? LIMIT 1', [$h['item_id'], $h['school_id'], $h['code'], $exceptId ?? 0]);
        if ($dup) throw AppException::conflict('Pattern code ' . $h['code'] . ' is already used for this garment' . ($h['school_id'] ? ' at this school' : '') . '.');
    }

    /** @param array<int, ?string> $sizes variant id => size group */
    private static function writeSizes(int $id, array $sizes): void
    {
        $keep = array_keys($sizes);
        $used = array_map('intval', Database::fetchColumn("SELECT DISTINCT l.variant_id FROM plan_lines l JOIN school_production_plans sp ON sp.id = l.plan_id
                                                            WHERE l.pattern_id = ? AND sp.status NOT IN ('cancelled','closed') AND (l.approved_qty > 0 OR l.released_qty > 0)", [$id]));
        foreach (array_diff($used, $keep) as $vid) throw AppException::businessRule('Size ' . Stock::variant($vid)['size'] . ' is on an open school job card, so it stays in the pattern.');
        Database::execute('DELETE FROM pattern_sizes WHERE pattern_id = ?' . ($keep ? ' AND variant_id NOT IN (' . Database::placeholders($keep) . ')' : ''), array_merge([$id], $keep));
        foreach ($sizes as $vid => $grp) {
            $sort = (int)Database::value('SELECT sort_order FROM item_variants WHERE id = ?', [$vid]);
            Database::execute('INSERT INTO pattern_sizes (pattern_id, variant_id, size_group, sort) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE size_group = VALUES(size_group), sort = VALUES(sort)', [$id, $vid, $grp, $sort]);
        }
    }

    private static function writeGroups(int $id, array $groups): void
    {
        $existing = array_map('intval', Database::fetchColumn('SELECT id FROM pattern_groups WHERE pattern_id = ?', [$id]));
        $kept = [];
        foreach ($groups as $i => $g) {
            $row = ['label' => $g['label'], 'classes' => implode(',', $g['classes']), 'gender' => $g['gender'], 'sort' => $i];
            if ($g['id'] && in_array($g['id'], $existing, true)) {
                Database::update('pattern_groups', $row, ['id' => $g['id']]);
                $gid = (int)$g['id'];
            } else {
                $gid = Database::insert('pattern_groups', ['pattern_id' => $id] + $row);
            }
            $kept[] = $gid;
            Database::execute('DELETE FROM pattern_group_sizes WHERE group_id = ?', [$gid]);
            foreach ($g['variant_ids'] as $vid) Database::insert('pattern_group_sizes', ['group_id' => $gid, 'variant_id' => $vid]);
        }
        foreach (array_diff($existing, $kept) as $gone) {
            $plan = Database::value("SELECT sp.plan_no FROM plan_lines l JOIN school_production_plans sp ON sp.id = l.plan_id WHERE l.group_id = ? AND sp.status NOT IN ('cancelled') LIMIT 1", [$gone]);
            if ($plan) throw AppException::businessRule("A class group of this pattern is used by school job card $plan, so it cannot be removed. Change its classes or sizes instead.");
            Database::execute('DELETE FROM pattern_group_sizes WHERE group_id = ?', [$gone]);
            Database::execute('DELETE FROM pattern_groups WHERE id = ?', [$gone]);
        }
    }

    /** New versions of the consumption rows that changed; rows of size groups or sizes no longer set are retired. */
    private static function writeConsumption(Request $request, int $id, array $c): void
    {
        $p = Database::fetch('SELECT * FROM patterns WHERE id = ?', [$id]);
        $type = Database::value('SELECT item_type FROM items WHERE id = ?', [(int)$p['item_id']]) === 'cut_kit' ? 'cut_kit' : 'uniform';
        $active = Database::fetchAll("SELECT * FROM boms WHERE pattern_id = ? AND status = 'active' AND component_no = 1", [$id]);
        $byKey = [];
        foreach ($active as $b) $byKey[$b['size_group'] !== null ? 'g:' . $b['size_group'] : ($b['size'] !== null ? 's:' . $b['size'] : 'all')] = $b;
        $wanted = [];
        foreach ($c['rows'] as $r) {
            $key = $r['size_group'] !== null ? 'g:' . $r['size_group'] : 's:' . $r['size'];
            $wanted[$key] = true;
            $cur = $byKey[$key] ?? null;
            // GA1-27: preserve existing cutting slabs when the `slabs` key is omitted; an explicit `slabs: []` clears them.
            $slabs = $r['has_slabs'] ? ($r['slabs'] ?? []) : ($cur ? BomController::slabsOf((int)$cur['id']) : []);
            $data = BomController::validate([
                'bom_type' => $type, 'output_item_id' => (int)$p['item_id'], 'size' => $r['size'], 'size_group' => $r['size_group'], 'school_id' => $p['school_id'],
                'input_variant_id' => (int)$p['fabric_variant_id'], 'metres_per_pc' => $r['metres_per_pc'], 'wastage_pct' => $c['wastage_pct'], 'wastage_included' => $c['wastage_included'],
                'effective_from' => $c['effective_from'], 'pattern_id' => $id, 'slabs' => $slabs,
            ]);
            if ($cur && abs((float)$cur['metres_per_pc'] - (float)$data['metres_per_pc']) < 0.0005 && (int)$cur['input_variant_id'] === (int)$data['input_variant_id']
                && abs((float)$cur['wastage_pct'] - (float)$data['wastage_pct']) < 0.005 && (int)$cur['wastage_included'] === (int)$data['wastage_included']
                && BomController::slabsOf((int)$cur['id']) == $data['slabs']) continue;
            BomController::createVersion($request, $data, $cur);
        }
        foreach ($byKey as $key => $b) {
            if (isset($wanted[$key])) continue;
            Database::execute("UPDATE boms SET status = 'retired' WHERE id = ?", [(int)$b['id']]);
            Audit::log($request, 'bom_retired', 'boms', (int)$b['id'], null, ['pattern_id' => $id, 'reason' => 'no longer set on the pattern']);
        }
    }

    private static function fabricLabelSql(): string
    {
        return "(SELECT CONCAT(fi.name, IF(fv.colour IS NULL OR fv.colour = '', '', CONCAT(' · ', fv.colour)), ' (', fv.variant_sku, ')') FROM item_variants fv JOIN items fi ON fi.id = fv.item_id WHERE fv.id = p.fabric_variant_id)";
    }
}
