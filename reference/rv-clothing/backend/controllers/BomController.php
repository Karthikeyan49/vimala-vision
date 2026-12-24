<?php
declare(strict_types=1);

/**
 * PR-01 Cutting Standards (the BOM) — fabric per uniform size and per cut-piece set, by school
 * and pattern, versioned. Meeting 2: "every school and pattern has its own consumption per size;
 * 100 pieces and 50 pieces consume differently; let us set it ourselves". So a standard row also
 * has a pattern (code + name) and quantity slabs (bom_slabs): from N pieces in a batch, this many
 * metres per piece. The whole size chart of a pattern is saved at once (POST /boms/standard).
 *
 * School production planning (docs/SCHOOL-PRODUCTION-PLAN.md): a standard row can belong to a Pattern record
 * (pattern_id) and be set for one size, for a size group of the pattern (size_group: "11–13"), or for every size.
 * A row for the size wins over its size group's row, which wins over an every-size row. wastage_included = 1 says
 * the metres already allow for wastage, so wastage_pct is not added again (effectiveWastage()).
 *
 * Checks (blueprint PR-01):
 *   • old work orders keep the BOM version used at creation (work_orders
 *     stores bom_id, bom_version and metres_per_pc; a revision is a new row)
 *   • different sizes can consume different fabric lengths (one row per size)
 *   • recoverable leftovers are separate from waste (returned vs scrap on the
 *     work-order receipt)
 */
class BomController
{
    private const SORT = ['style' => 'i.name', 'size' => 'b.size', 'version' => 'b.version_no', 'effective' => '(b.effective_from IS NULL) ASC, b.effective_from'];
    private const FLOATS = ['metres_per_pc', 'wastage_pct'];

    // GET /boms?type=uniform|cut_kit&status=active|all&output_item_id=&search=
    public function index(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $type = (string)$request->query('type', '');
        if (in_array($type, ['uniform', 'cut_kit'], true)) { $where .= ' AND b.bom_type = ?'; $params[] = $type; }
        $status = (string)$request->query('status', 'active');
        if (in_array($status, ['active', 'draft', 'retired'], true)) { $where .= ' AND b.status = ?'; $params[] = $status; }
        if ($oid = (int)$request->query('output_item_id', 0)) { $where .= ' AND b.output_item_id = ?'; $params[] = $oid; }
        if ($pid = (int)$request->query('pattern_id', 0)) { $where .= ' AND b.pattern_id = ?'; $params[] = $pid; }
        $search = trim((string)$request->query('search', ''));
        if ($sch = (int)$request->query('school_id', 0)) { $where .= ' AND b.school_id = ?'; $params[] = $sch; }
        if ($search !== '') { $where .= ' AND (i.name LIKE ? OR i.sku LIKE ? OR fv.variant_sku LIKE ? OR fi.name LIKE ? OR b.pattern_code LIKE ? OR b.pattern_name LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%", "%$search%"); }
        [$rows, $pg] = ListQuery::run($request,
            "b.*, i.sku AS output_sku, i.name AS output_name, i.uom AS output_uom, s.name AS school_name, fv.variant_sku AS fabric_sku, fi.name AS fabric_name, u.name AS created_by_name,
             (SELECT GROUP_CONCAT(CONCAT(bs.min_qty, ':', TRIM(TRAILING '0' FROM TRIM(TRAILING '.000' FROM bs.metres_per_pc))) ORDER BY bs.min_qty SEPARATOR ',') FROM bom_slabs bs WHERE bs.bom_id = b.id) AS slab_text",
            'FROM boms b JOIN items i ON i.id = b.output_item_id JOIN item_variants fv ON fv.id = b.input_variant_id JOIN items fi ON fi.id = fv.item_id
             LEFT JOIN schools s ON s.id = b.school_id LEFT JOIN users u ON u.user_id = b.created_by' . $where,
            $params, self::SORT, 'style');
        $counts = Database::fetch("SELECT SUM(bom_type = 'uniform' AND status = 'active') AS u, SUM(bom_type = 'cut_kit' AND status = 'active') AS k, COUNT(*) AS v FROM boms");
        foreach ($rows as &$r) {
            $r['slabs'] = self::parseSlabs($r['slab_text'] ?? null);
            unset($r['slab_text']);
        }
        unset($r);
        Response::paginated(Cast::rows($rows, self::FLOATS, ['wastage_included'], ['output_item_id', 'input_variant_id', 'school_id', 'version_no', 'pattern_id', 'component_no']), $pg, 200, [
            'summary' => ['counts' => ['uniform' => (int)$counts['u'], 'cut_kit' => (int)$counts['k'], 'versions' => (int)$counts['v']]],
        ]);
    }

    // GET /boms/{id} — one BOM version and every version of the same style / size / school.
    public function show(Request $request): void
    {
        $sel = "b.*, i.sku AS output_sku, i.name AS output_name, i.uom AS output_uom, s.name AS school_name, fv.variant_sku AS fabric_sku, fi.name AS fabric_name, u.name AS created_by_name
                FROM boms b JOIN items i ON i.id = b.output_item_id JOIN item_variants fv ON fv.id = b.input_variant_id JOIN items fi ON fi.id = fv.item_id
                LEFT JOIN schools s ON s.id = b.school_id LEFT JOIN users u ON u.user_id = b.created_by";
        $bom = Database::fetch("SELECT $sel WHERE b.id = ?", [(int)$request->param('id')]);
        if (!$bom) throw AppException::notFound('BOM');
        $versions = Database::fetchAll(
            "SELECT $sel WHERE b.output_item_id = ? AND (b.size <=> ?) AND (b.size_group <=> ?) AND (b.school_id <=> ?) AND (b.pattern_id <=> ?) AND b.component_no = ? ORDER BY b.version_no DESC",
            [(int)$bom['output_item_id'], $bom['size'], $bom['size_group'], $bom['school_id'], $bom['pattern_id'], (int)$bom['component_no']]
        );
        $ints = ['output_item_id', 'input_variant_id', 'school_id', 'version_no', 'pattern_id', 'component_no'];
        $bomRow = Cast::row($bom, self::FLOATS, ['wastage_included'], $ints);
        $bomRow['slabs'] = self::slabsOf((int)$bom['id']);
        $versionRows = Cast::rows($versions, self::FLOATS, ['wastage_included'], $ints);
        foreach ($versionRows as &$vr) $vr['slabs'] = self::slabsOf((int)$vr['id']);
        unset($vr);
        Response::success(['bom' => $bomRow, 'versions' => $versionRows]);
    }

    // POST /boms
    public function store(Request $request): void
    {
        $data = $this->read($request);
        $row = Database::transaction(fn() => self::createVersion($request, $data, null));
        Response::success($row, 'BOM v' . $row['version_no'] . ' saved', 201);
    }

    // POST /boms/{id}/revise { metres_per_pc, wastage_pct?, other_materials?, effective_from, input_variant_id? }
    public function revise(Request $request): void
    {
        $id = (int)$request->param('id');
        $row = Database::transaction(function () use ($request, $id) {
            $old = Database::fetch('SELECT * FROM boms WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('BOM');
            $body = $request->body() + [
                'bom_type' => $old['bom_type'], 'output_item_id' => $old['output_item_id'], 'size' => $old['size'], 'school_id' => $old['school_id'],
                'input_variant_id' => $old['input_variant_id'], 'wastage_pct' => $old['wastage_pct'], 'other_materials' => $old['other_materials'],
                'pattern_code' => $old['pattern_code'], 'pattern_name' => $old['pattern_name'], 'notes' => $old['notes'],
                'pattern_id' => $old['pattern_id'], 'size_group' => $old['size_group'], 'wastage_included' => (bool)$old['wastage_included'],
                'slabs' => self::slabsOf((int)$old['id']),
                'component_no' => (int)$old['component_no'], 'component' => $old['component'],
            ];
            $data = self::validate($body, allowSizeFabricOverride: true);
            return self::createVersion($request, $data, $old);
        });
        Response::success($row, 'Revised to v' . $row['version_no']);
    }

    // POST /boms/{id}/retire
    public function retire(Request $request): void
    {
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            if (Database::execute("UPDATE boms SET status = 'retired' WHERE id = ? AND status <> 'retired'", [$id]) === 0) throw AppException::notFound('Active BOM');
            Audit::log($request, 'bom_retired', 'boms', $id);
        });
        Response::success(null, 'BOM retired');
    }

    /**
     * POST /boms/estimate { output_item_id, school_id?, lines: [{ variant_id | size, qty }], location_id? }
     * The quantity calculator: fabric needed per fabric SKU, and what is free at the warehouse.
     */
    public function estimate(Request $request): void
    {
        $body = $request->body();
        foreach (['school_id', 'pattern_id', 'location_id'] as $optId) {
            if (array_key_exists($optId, $body) && ($body[$optId] === 0 || $body[$optId] === '0')) {
                $body[$optId] = null;
            }
        }
        $in = new Input($body);
        $item = $in->int('output_item_id', true, 1, PHP_INT_MAX, 'Output item');
        $school = $in->int('school_id', false, 1);
        $pattern = $in->int('pattern_id', false, 1);
        $loc = $in->int('location_id', false, 1);
        $rows = $in->rows('lines', true, 100, 'size');
        $in->done();
        if ($pattern) {
            $pat = Database::fetch('SELECT item_id, school_id FROM patterns WHERE id = ?', [$pattern]);
            if (!$pat) throw AppException::validation(['pattern_id' => 'Pattern not found']);
            if ((int)$pat['item_id'] !== $item) throw AppException::validation(['pattern_id' => 'The pattern makes another garment']);
            if ($school === null && $pat['school_id'] !== null) $school = (int)$pat['school_id'];
        }
        $lines = [];
        foreach ($rows as $r) {
            $size = isset($r['variant_id']) ? (string)(Database::value('SELECT size FROM item_variants WHERE id = ?', [(int)$r['variant_id']]) ?? '') : (string)($r['size'] ?? '');
            $qty = (float)($r['qty'] ?? 0);
            if ($qty > 0) $lines[] = ['size' => $size, 'qty' => $qty];
        }
        $loc ??= (int)Database::value("SELECT id FROM locations WHERE type = 'warehouse' AND is_active = 1 ORDER BY id LIMIT 1");
        Response::success(self::estimateFor($item, $school, $lines, $loc ?: null, $pattern));
    }

    /**
     * Fabric for a size mix: one active BOM per size (school-specific first, then
     * the generic one). @return array{lines: array, fabrics: array, missing: string[]}
     */
    public static function estimateFor(int $itemId, ?int $schoolId, array $lines, ?int $locationId, ?int $patternId = null, ?string $asOf = null): array
    {
        $itemType = (string)Database::value('SELECT item_type FROM items WHERE id = ?', [$itemId]);
        $compNos = $itemType === 'cut_kit' ? [1, 2, 3] : [1];
        $out = [];
        $fabrics = [];
        $primaryFabrics = [];
        $byComp = [];
        $missing = [];
        // A batch's consumption follows its size (the standard) and its size (the slab): the
        // whole batch's pieces decide which slab applies.
        $batch = (int)round(array_sum(array_map(fn($l) => (float)$l['qty'], $lines)));
        foreach ($lines as $l) {
            $sz = $l['size'] !== '' ? $l['size'] : null;
            $bom1 = self::activeFor($itemId, $sz, $schoolId, $patternId, 1, $asOf);
            if (!$bom1) { $missing[] = $l['size'] !== '' ? $l['size'] : 'all sizes'; continue; }
            $components = [];
            $lineMetres = 0.0;
            $linePerPc = 0.0;
            foreach ($compNos as $compNo) {
                $bom = $compNo === 1 ? $bom1 : self::activeFor($itemId, $sz, $schoolId, $patternId, $compNo, $asOf);
                if (!$bom) continue;
                $bom['metres_per_pc'] = self::metresFor($bom, $batch);
                $per = (float)$bom['metres_per_pc'] * (1 + self::effectiveWastage($bom) / 100);
                $metres = round($per * $l['qty'], 3);
                $fid = (int)$bom['input_variant_id'];
                $lineMetres = round($lineMetres + $metres, 3);
                $linePerPc += $per;
                $components[] = [
                    'component_no' => $compNo,
                    'component' => $bom['component'] ?? ($compNo === 1 ? 'Main fabric' : "Fabric $compNo"),
                    'bom_id' => (int)$bom['id'],
                    'version_no' => (int)$bom['version_no'],
                    'fabric_variant_id' => $fid,
                    'metres_per_pc' => (float)$bom['metres_per_pc'],
                    'wastage_pct' => (float)$bom['wastage_pct'],
                    'wastage_included' => (bool)$bom['wastage_included'],
                    'per_pc' => round($per, 4),
                    'metres' => $metres,
                ];
                $byComp[$compNo][$fid] = true;
                $fabrics[$fid] ??= ['variant_id' => $fid, 'label' => Stock::variant($fid)['label'], 'metres' => 0.0, 'available' => $locationId ? Stock::available($fid, $locationId) : null];
                $fabrics[$fid]['metres'] = round($fabrics[$fid]['metres'] + $metres, 3);
            }
            $fid1 = (int)$bom1['input_variant_id'];
            $primaryFabrics[$fid1] ??= ['variant_id' => $fid1, 'label' => Stock::variant($fid1)['label'], 'metres' => 0.0, 'available' => $locationId ? Stock::available($fid1, $locationId) : null];
            $primaryFabrics[$fid1]['metres'] = round($primaryFabrics[$fid1]['metres'] + $components[0]['metres'], 3);
            $out[] = [
                'size' => $l['size'], 'qty' => $l['qty'], 'bom_id' => (int)$bom1['id'], 'version_no' => (int)$bom1['version_no'], 'pattern_code' => $bom1['pattern_code'],
                'metres_per_pc' => (float)$components[0]['metres_per_pc'], 'wastage_pct' => (float)$bom1['wastage_pct'], 'wastage_included' => (bool)$bom1['wastage_included'],
                'per_pc' => round($linePerPc, 4), 'metres' => $lineMetres, 'fabric_variant_id' => $fid1,
                'pattern_id' => $bom1['pattern_id'] !== null ? (int)$bom1['pattern_id'] : null,
                'components' => $components,
            ];
        }
        $fabricConflict = false;
        foreach ($byComp as $compFids) {
            if (count($compFids) > 1) { $fabricConflict = true; break; }
        }
        foreach ($fabrics as &$f) $f['short'] = $f['available'] !== null ? round(max(0, $f['metres'] - $f['available']), 3) : null;
        unset($f);
        foreach ($primaryFabrics as &$pf) $pf['short'] = $pf['available'] !== null ? round(max(0, $pf['metres'] - $pf['available']), 3) : null;
        unset($pf);
        return [
            'lines' => $out,
            'fabrics' => array_values($fabrics),
            'primary_fabrics' => array_values($primaryFabrics),
            'fabric_conflict' => $fabricConflict,
            'missing' => $missing,
        ];
    }

    /** The wastage % to add on top of a standard's metres: none when the metres already include it. */
    public static function effectiveWastage(array $bom): float
    {
        return !empty($bom['wastage_included']) ? 0.0 : (float)$bom['wastage_pct'];
    }

    /**
     * Metres per piece for a batch of $qty pieces: the slab with the highest "from" quantity at or
     * below $qty, else the standard's own figure (docs/IMPLEMENTATION-PLAN.md §6).
     */
    public static function metresFor(array $bom, int $qty): float
    {
        $slab = $qty > 0 ? Database::value(
            'SELECT metres_per_pc FROM bom_slabs WHERE bom_id = ? AND min_qty <= ? ORDER BY min_qty DESC LIMIT 1',
            [(int)$bom['id'], $qty]
        ) : null;
        return round((float)($slab ?? $bom['metres_per_pc']), 3);
    }

    /** @return array<int, array{min_qty:int, metres_per_pc:float}> */
    public static function slabsOf(int $bomId): array
    {
        return array_map(fn($r) => ['min_qty' => (int)$r['min_qty'], 'metres_per_pc' => (float)$r['metres_per_pc']],
            Database::fetchAll('SELECT min_qty, metres_per_pc FROM bom_slabs WHERE bom_id = ? ORDER BY min_qty', [$bomId]));
    }

    private static function parseSlabs(?string $text): array
    {
        if (!$text) return [];
        return array_map(function ($p) { [$q, $m] = explode(':', $p) + [1 => '0']; return ['min_qty' => (int)$q, 'metres_per_pc' => (float)$m]; }, explode(',', $text));
    }

    /**
     * GET /boms/standard?output_item_id=&school_id= — a pattern's whole size chart: every active
     * size of the item with its standard (school-specific first, else the generic one) and slabs.
     * The cut planner and the standard editor read this.
     */
    public function standard(Request $request): void
    {
        $item = (int)$request->query('output_item_id', 0);
        if (!$item) throw AppException::validation(['output_item_id' => 'Choose the garment or cut piece']);
        $school = (int)$request->query('school_id', 0) ?: null;
        $patternId = (int)$request->query('pattern_id', 0) ?: null;
        Response::success(self::standardFor($item, $school, $patternId));
    }

    public static function standardFor(int $itemId, ?int $schoolId, ?int $patternId = null): array
    {
        $item = Database::fetch('SELECT id, sku, name, item_type, uom, school_id, kit_fabric_variant_id, kit_metres FROM items WHERE id = ?', [$itemId]);
        if (!$item) throw AppException::notFound('Item');
        $patternRow = null;
        $patternSizes = [];
        if ($patternId !== null) {
            $patternRow = Database::fetch('SELECT id, code, name, school_id, item_id, fabric_variant_id FROM patterns WHERE id = ?', [$patternId]);
            if (!$patternRow) throw AppException::notFound('Pattern');
            if ((int)$patternRow['item_id'] !== $itemId) throw AppException::validation(['pattern_id' => 'The pattern makes another garment']);
            if ($schoolId === null && $patternRow['school_id'] !== null) $schoolId = (int)$patternRow['school_id'];
            foreach (Database::fetchAll('SELECT variant_id, size_group FROM pattern_sizes WHERE pattern_id = ?', [$patternId]) as $ps) {
                $patternSizes[(int)$ps['variant_id']] = $ps['size_group'];
            }
        }
        $sizes = Database::fetchAll('SELECT id, size, variant_sku FROM item_variants WHERE item_id = ? AND is_active = 1 ORDER BY sort_order, id', [$itemId]);
        $rows = [];
        $fabric = $patternRow && $patternRow['fabric_variant_id'] !== null ? (int)$patternRow['fabric_variant_id'] : null;
        $pattern = [
            'id' => $patternRow ? (int)$patternRow['id'] : $patternId,
            'code' => $patternRow ? $patternRow['code'] : null,
            'name' => $patternRow ? $patternRow['name'] : null,
            'fabric_variant_id' => $patternRow && $patternRow['fabric_variant_id'] !== null ? (int)$patternRow['fabric_variant_id'] : null,
            'fabric_label' => $patternRow && $patternRow['fabric_variant_id'] !== null ? Stock::variant((int)$patternRow['fabric_variant_id'])['label'] : null,
        ];
        foreach ($sizes as $v) {
            $vid = (int)$v['id'];
            $size = $v['size'] !== null && $v['size'] !== '' ? $v['size'] : null;
            $bom = self::activeFor($itemId, $size, $schoolId, $patternId);
            if ($bom) {
                if ($fabric === null || ($patternId && $bom['pattern_id'] !== null && (int)$bom['pattern_id'] === $patternId)) {
                    $fabric = (int)$bom['input_variant_id'];
                }
                $pattern['id'] ??= $bom['pattern_id'] !== null ? (int)$bom['pattern_id'] : null;
                $pattern['code'] ??= $bom['pattern_code'];
                $pattern['name'] ??= $bom['pattern_name'];
            }
            $rows[] = [
                'variant_id' => $vid, 'size' => $size, 'variant_sku' => $v['variant_sku'],
                'in_pattern' => $patternId === null || array_key_exists($vid, $patternSizes),
                'pattern_size_group' => $patternSizes[$vid] ?? null,
                'bom_id' => $bom ? (int)$bom['id'] : null, 'version_no' => $bom ? (int)$bom['version_no'] : null,
                'school_specific' => $bom ? $bom['school_id'] !== null : false,
                'pattern_specific' => $bom ? ($patternId !== null && $bom['pattern_id'] !== null && (int)$bom['pattern_id'] === $patternId) : false,
                // A cut kit without its own standard falls back to the item's "metres per set".
                'metres_per_pc' => $bom ? (float)$bom['metres_per_pc'] : ($item['item_type'] === 'cut_kit' && $item['kit_metres'] !== null ? (float)$item['kit_metres'] : null),
                'wastage_pct' => $bom ? (float)$bom['wastage_pct'] : 0.0,
                'wastage_included' => $bom ? (bool)$bom['wastage_included'] : false,
                'size_group' => $bom['size_group'] ?? null,
                'slabs' => $bom ? self::slabsOf((int)$bom['id']) : [],
                'fabric_variant_id' => $bom ? (int)$bom['input_variant_id'] : ($item['kit_fabric_variant_id'] !== null ? (int)$item['kit_fabric_variant_id'] : null),
            ];
        }
        $fabric ??= $item['kit_fabric_variant_id'] !== null ? (int)$item['kit_fabric_variant_id'] : null;
        $mainName = null;
        foreach ($rows as $r) if ($r['bom_id'] && $mainName === null) $mainName = Database::value('SELECT component FROM boms WHERE id = ?', [$r['bom_id']]);
        // Every fabric of the set (brief v2 I1): component 1 is the main fabric above; 2 and 3 are cut from their own rolls.
        $components = [[
            'component_no' => 1, 'component' => $mainName ?: 'Main fabric', 'fabric_variant_id' => $fabric, 'fabric_label' => $fabric ? Stock::variant($fabric)['label'] : null,
            'sizes' => array_map(fn($r) => ['variant_id' => $r['variant_id'], 'size' => $r['size'], 'bom_id' => $r['bom_id'], 'version_no' => $r['version_no'],
                                           'metres_per_pc' => $r['metres_per_pc'], 'wastage_pct' => $r['wastage_pct'], 'wastage_included' => $r['wastage_included'],
                                           'size_group' => $r['size_group'], 'slabs' => $r['slabs']], $rows),
        ]];
        $cp = [$itemId, $schoolId];
        $extra = Database::fetchColumn("SELECT DISTINCT component_no FROM boms WHERE output_item_id = ? AND status = 'active' AND component_no > 1 AND (school_id IS NULL OR school_id <=> ?)"
            . ($patternId ? ' AND (pattern_id = ? OR pattern_id IS NULL)' : '') . ' ORDER BY component_no', $patternId ? [...$cp, $patternId] : $cp);
        foreach ($extra as $no) {
            $cs = [];
            $cf = null;
            $cname = null;
            foreach ($sizes as $v) {
                $size = $v['size'] !== null && $v['size'] !== '' ? $v['size'] : null;
                $bom = self::activeFor($itemId, $size, $schoolId, $patternId, (int)$no);
                if ($bom) { $cf ??= (int)$bom['input_variant_id']; $cname ??= $bom['component']; }
                $cs[] = ['variant_id' => (int)$v['id'], 'size' => $size, 'bom_id' => $bom ? (int)$bom['id'] : null, 'version_no' => $bom ? (int)$bom['version_no'] : null,
                         'metres_per_pc' => $bom ? (float)$bom['metres_per_pc'] : null, 'wastage_pct' => $bom ? (float)$bom['wastage_pct'] : 0.0,
                         'wastage_included' => $bom ? (bool)$bom['wastage_included'] : false, 'size_group' => $bom['size_group'] ?? null,
                         'slabs' => $bom ? self::slabsOf((int)$bom['id']) : [], 'fabric_variant_id' => $bom ? (int)$bom['input_variant_id'] : null];
            }
            if (!$cf) continue;
            $components[] = ['component_no' => (int)$no, 'component' => $cname ?: 'Fabric ' . $no, 'fabric_variant_id' => $cf, 'fabric_label' => Stock::variant($cf)['label'], 'sizes' => $cs];
        }
        $patParams = [$itemId];
        $patWhere = 'WHERE item_id = ? AND is_active = 1';
        if ($schoolId !== null) {
            $patWhere .= ' AND (school_id = ? OR school_id IS NULL)';
            $patParams[] = $schoolId;
        }
        $patterns = Cast::rows(Database::fetchAll("SELECT id, code, name, school_id, fabric_variant_id FROM patterns $patWhere ORDER BY (school_id IS NOT NULL) DESC, priority, name", $patParams),
            [], [], ['id', 'school_id', 'fabric_variant_id']);
        return [
            'item' => Cast::row($item, ['kit_metres'], [], ['id', 'school_id', 'kit_fabric_variant_id']),
            'school_id' => $schoolId, 'pattern' => $pattern, 'patterns' => $patterns,
            'fabric_variant_id' => $fabric, 'fabric_label' => $fabric ? Stock::variant($fabric)['label'] : null,
            'sizes' => $rows,
            'components' => $components,
        ];
    }

    /**
     * Metres of one component per set of a size, at the batch's slab. $c is a component of standardFor()['components'].
     * Null when the size has no figure for that fabric.
     */
    public static function componentMetres(array $c, int $variantId, int $batch): ?float
    {
        foreach ($c['sizes'] as $s) {
            if ((int)$s['variant_id'] !== $variantId) continue;
            if (!$s['metres_per_pc']) return null;
            return $s['bom_id'] && $s['slabs'] ? self::metresFor(['id' => $s['bom_id'], 'metres_per_pc' => $s['metres_per_pc']], $batch) : (float)$s['metres_per_pc'];
        }
        return null;
    }

    /**
     * POST /boms/standard/remove-fabric { output_item_id, school_id?, pattern_id?, component_no } — a further fabric
     * is no longer part of the set: its rows retire (kept for history). The main fabric cannot be removed.
     */
    public function removeComponent(Request $request): void
    {
        $in = new Input($request->body());
        $item = $in->int('output_item_id', true, 1, PHP_INT_MAX, 'Cut set');
        $school = $in->int('school_id', false, 1);
        $pattern = $in->int('pattern_id', false, 1);
        $no = $in->int('component_no', true, 2, 3, 'Fabric no.');
        $in->done();
        Idempotency::run($request, 'boms.remove_component', function () use ($request, $item, $school, $pattern, $no) {
            $n = Database::execute("UPDATE boms SET status = 'retired' WHERE output_item_id = ? AND school_id <=> ? AND pattern_id <=> ? AND component_no = ? AND status = 'active'",
                [$item, $school, $pattern, $no]);
            if (!$n) throw AppException::notFound('That fabric of the set');
            Audit::log($request, 'bom_component_removed', 'items', $item, null, ['component_no' => $no, 'school_id' => $school, 'pattern_id' => $pattern, 'rows' => $n]);
            return [self::standardFor($item, $school, $pattern), 'Fabric removed from the set', 200];
        }, true);
    }

    /**
     * POST /boms/standard — save a pattern's size chart in one go (Idempotency-Key).
     * { output_item_id, school_id?, input_variant_id, pattern_code?, pattern_name?, effective_from, wastage_pct?,
     *   sizes: [{ size, metres_per_pc, slabs?: [{min_qty, metres_per_pc}] }] }
     * A size whose figures did not change keeps its version; a changed one gets a new version.
     */
    public function saveStandard(Request $request): void
    {
        $in = new Input($request->body());
        $item = $in->int('output_item_id', true, 1, PHP_INT_MAX, 'Garment / cut piece');
        $school = $in->int('school_id', false, 1);
        $fabric = $in->int('input_variant_id', true, 1, PHP_INT_MAX, 'Fabric');
        $code = $in->str('pattern_code', false, 30, 'Pattern code');
        $name = $in->str('pattern_name', false, 80, 'Pattern name');
        $from = $in->date('effective_from', true, 'Effective from');
        $wastage = $in->num('wastage_pct', false, 0, 100) ?? 0.0;
        $included = $in->bool('wastage_included', false);
        $patternId = $in->int('pattern_id', false, 1);
        $sizes = $in->rows('sizes', true, 60, 'size');
        $compNo = $in->int('component_no', false, 1, 3, 'Fabric no.') ?? 1;
        $compName = $in->str('component', false, 40, 'Fabric part');
        $in->done();
        $type = Database::value('SELECT item_type FROM items WHERE id = ?', [$item]);
        if (!in_array($type, ['garment', 'cut_kit'], true)) throw AppException::validation(['output_item_id' => 'Choose a uniform or a cut-piece item']);
        if ($compNo > 1 && $type !== 'cut_kit') throw AppException::validation(['component_no' => 'Only a cut set is cut from more than one fabric']);
        Idempotency::run($request, 'boms.standard', function () use ($request, $item, $school, $fabric, $code, $name, $from, $wastage, $included, $patternId, $sizes, $type, $compNo, $compName) {
            // The pattern named here is a Pattern record (made the first time a new code is saved).
            $pattern = PatternController::resolve($request, $patternId, $item, $school, $code, $name, $fabric);
            if ($pattern) { $code = $pattern['code']; $name = $pattern['name']; }
            $pid = $pattern ? (int)$pattern['id'] : null;
            $saved = 0;
            $kept = 0;
            foreach ($sizes as $i => $raw) {
                $li = new Input($raw);
                $size = $li->str('size', false, 20, 'Size');
                $sizeGroup = $li->str('size_group', false, 30, 'Size group');
                $m = $li->num('metres_per_pc', false, 0, 1000, 'Metres');
                $slabs = $li->rows('slabs', false, 10, 'slab');
                $li->done();
                if (!$m) continue;
                $sizeGroup = $sizeGroup !== null && trim($sizeGroup) !== '' ? trim($sizeGroup) : null;
                if ($sizeGroup !== null) $size = null;
                if ($sizeGroup !== null) {
                    $current = $pid ? Database::fetch(
                        "SELECT * FROM boms WHERE output_item_id = ? AND pattern_id = ? AND size_group = ? AND component_no = ? AND status = 'active' ORDER BY effective_from DESC, version_no DESC LIMIT 1",
                        [$item, $pid, $sizeGroup, $compNo]
                    ) : null;
                } else {
                    $current = self::activeFor($item, $size, $school, $pid, $compNo, strictPattern: true);
                }
                $exact = $current && ($current['school_id'] === null ? null : (int)$current['school_id']) === $school && $current['size'] === $size
                    && ($current['pattern_id'] === null ? null : (int)$current['pattern_id']) === $pid && $current['size_group'] === $sizeGroup;
                $newSlabs = self::cleanSlabs($slabs, "sizes.$i");
                $sameDateOrNow = $from <= date('Y-m-d') || ($current && $current['effective_from'] === $from);
                if ($exact && $sameDateOrNow && abs((float)$current['metres_per_pc'] - $m) < 0.0005 && (int)$current['input_variant_id'] === $fabric
                    && $current['pattern_code'] === $code && $current['pattern_name'] === $name && abs((float)$current['wastage_pct'] - $wastage) < 0.005
                    && (bool)$current['wastage_included'] === $included && $current['component'] === $compName && self::slabsOf((int)$current['id']) == $newSlabs) { $kept++; continue; }
                $data = self::validate([
                    'bom_type' => $type === 'cut_kit' ? 'cut_kit' : 'uniform', 'output_item_id' => $item, 'size' => $size, 'size_group' => $sizeGroup, 'school_id' => $school,
                    'input_variant_id' => $fabric, 'metres_per_pc' => $m, 'wastage_pct' => $wastage, 'wastage_included' => $included, 'effective_from' => $from,
                    'pattern_code' => $code, 'pattern_name' => $name, 'pattern_id' => $pid, 'slabs' => $newSlabs,
                    'component_no' => $compNo, 'component' => $compName,
                ]);
                self::createVersion($request, $data, $exact ? $current : null);
                $saved++;
            }
            if (!$saved && !$kept) throw AppException::validation(['sizes' => 'Enter metres for at least one size']);
            return [self::standardFor($item, $school, $pid), $saved ? "Standard saved: $saved size" . ($saved === 1 ? '' : 's') . ' updated' : 'Nothing changed', 200];
        }, true);
    }

    // ── PR-a Trims in the BOM ───────────────────────────────────────────────

    /**
     * GET /bom-trims?output_item_id=&status=active|inactive|all&search=
     * The trims (buttons, thread, labels, zips, elastic, polybags …) a garment uses per piece, by size or for every size.
     */
    public function trims(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        $status = (string)$request->query('status', 'active');
        if ($status === 'active') $where .= ' AND t.is_active = 1';
        elseif ($status === 'inactive') $where .= ' AND t.is_active = 0';
        if ($oid = (int)$request->query('output_item_id', 0)) { $where .= ' AND t.output_item_id = ?'; $params[] = $oid; }
        if ($sch = (int)$request->query('school_id', 0)) { $where .= ' AND (t.school_id = ? OR t.school_id IS NULL)'; $params[] = $sch; }
        if ($pat = (int)$request->query('pattern_id', 0)) { $where .= ' AND (t.pattern_id = ? OR t.pattern_id IS NULL)'; $params[] = $pat; }
        if ($tid = (int)$request->query('trim_variant_id', 0)) { $where .= ' AND t.trim_variant_id = ?'; $params[] = $tid; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (i.name LIKE ? OR i.sku LIKE ? OR ti.name LIKE ? OR tv.variant_sku LIKE ? OR t.notes LIKE ? OR sc.name LIKE ? OR pt.name LIKE ? OR pt.code LIKE ?)'; array_push($params, ...array_fill(0, 8, "%$search%")); }
        [$rows, $pg] = ListQuery::run($request,
            "t.*, i.name AS output_name, i.sku AS output_sku, i.item_type AS output_type, tv.variant_sku AS trim_sku, ti.name AS trim_name, ti.uom AS trim_uom,
             sc.name AS school_name, pt.code AS pattern_code, pt.name AS pattern_name,
             COALESCE((SELECT SUM(b.on_hand - b.reserved) FROM stock_balances b JOIN locations l ON l.id = b.location_id WHERE b.variant_id = t.trim_variant_id AND l.type = 'warehouse'), 0) AS warehouse_stock",
            'FROM bom_trims t JOIN items i ON i.id = t.output_item_id JOIN item_variants tv ON tv.id = t.trim_variant_id JOIN items ti ON ti.id = tv.item_id
             LEFT JOIN schools sc ON sc.id = t.school_id LEFT JOIN patterns pt ON pt.id = t.pattern_id' . $where,
            $params, ['garment' => 'i.name', 'trim' => 'ti.name', 'size' => 't.size', 'qty' => 't.qty_per_piece'], 'garment');
        $c = Database::fetch('SELECT SUM(is_active = 1) AS a, SUM(is_active = 0) AS n, COUNT(DISTINCT IF(is_active = 1, output_item_id, NULL)) AS g FROM bom_trims');
        Response::paginated(Cast::rows($rows, ['qty_per_piece', 'warehouse_stock'], ['is_active'], ['output_item_id', 'school_id', 'pattern_id', 'trim_variant_id']), $pg, 200, [
            'summary' => ['counts' => ['active' => (int)$c['a'], 'inactive' => (int)$c['n'], 'garments' => (int)$c['g']]],
        ]);
    }

    // GET /bom-trims/{id} — single trim row (supports direct edit links and refresh).
    public function showTrim(Request $request): void
    {
        $id = (int)$request->param('id');
        if (!Database::value('SELECT 1 FROM bom_trims WHERE id = ?', [$id])) throw AppException::notFound('Trim');
        Response::success(self::trimRow($id));
    }

    // POST /bom-trims { output_item_id, size?, trim_variant_id, qty_per_piece, notes? }
    public function storeTrim(Request $request): void
    {
        $d = $this->readTrim($request->body(), null);
        $id = Database::transaction(function () use ($request, $d) {
            $d['created_by'] = (int)$request->user['user_id'];
            $id = Database::insert('bom_trims', $d);
            Audit::log($request, 'bom_trim_added', 'bom_trims', $id, null, $d);
            return $id;
        });
        Response::success(self::trimRow($id), 'Trim added', 201);
    }

    // PUT /bom-trims/{id} { size?, trim_variant_id?, qty_per_piece?, notes?, is_active? }
    public function updateTrim(Request $request): void
    {
        $id = (int)$request->param('id');
        $old = Database::fetch('SELECT * FROM bom_trims WHERE id = ?', [$id]);
        if (!$old) throw AppException::notFound('Trim');
        $d = $this->readTrim($request->body() + [
            'output_item_id' => $old['output_item_id'], 'school_id' => $old['school_id'], 'pattern_id' => $old['pattern_id'],
            'size' => $old['size'], 'trim_variant_id' => $old['trim_variant_id'],
            'qty_per_piece' => $old['qty_per_piece'], 'notes' => $old['notes'], 'is_active' => $old['is_active'],
        ], $id);
        Database::transaction(function () use ($request, $id, $old, $d) {
            EditVersion::claim('bom_trims', $id, EditVersion::from($request->body()), 'This trim');
            Database::update('bom_trims', $d, ['id' => $id]);
            Audit::log($request, 'bom_trim_changed', 'bom_trims', $id, ['qty' => $old['qty_per_piece'], 'size' => $old['size'], 'active' => $old['is_active']], ['qty' => $d['qty_per_piece'], 'size' => $d['size'], 'active' => $d['is_active']]);
        });
        Response::success(self::trimRow($id), 'Trim saved');
    }

    // DELETE /bom-trims/{id} — job cards already made keep the requirement they were made with.
    public function deleteTrim(Request $request): void
    {
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            $old = Database::fetch('SELECT * FROM bom_trims WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Trim');
            Database::execute('DELETE FROM bom_trims WHERE id = ?', [$id]);
            Audit::log($request, 'bom_trim_removed', 'bom_trims', $id, $old);
        });
        Response::success(null, 'Trim removed');
    }

    private function readTrim(array $body, ?int $exceptId): array
    {
        $in = new Input($body);
        $d = [
            'output_item_id'  => $in->int('output_item_id', true, 1, PHP_INT_MAX, 'Garment'),
            'school_id'       => $in->int('school_id', false, 1),
            'pattern_id'      => $in->int('pattern_id', false, 1),
            'size'            => $in->str('size', false, 20, 'Size'),
            'trim_variant_id' => $in->int('trim_variant_id', true, 1, PHP_INT_MAX, 'Trim'),
            'qty_per_piece'   => $in->num('qty_per_piece', true, 0.001, 1000, 'Quantity per piece'),
            'notes'           => $in->str('notes', false, 255),
            'is_active'       => $in->bool('is_active', true) ? 1 : 0,
        ];
        $in->done();
        if ($d['size'] === '') $d['size'] = null;
        $item = Database::fetch('SELECT item_type, name FROM items WHERE id = ?', [$d['output_item_id']]);
        if (!$item) throw AppException::validation(['output_item_id' => 'Item not found']);
        if (!in_array($item['item_type'], ['garment', 'cut_kit'], true)) throw AppException::validation(['output_item_id' => 'Trims belong to a uniform or a cut-piece item']);
        if ($d['school_id'] !== null && !Database::value('SELECT 1 FROM schools WHERE id = ?', [$d['school_id']])) {
            throw AppException::validation(['school_id' => 'School not found']);
        }
        if ($d['pattern_id'] !== null) {
            $pat = Database::fetch('SELECT id, item_id, school_id FROM patterns WHERE id = ?', [$d['pattern_id']]);
            if (!$pat) throw AppException::validation(['pattern_id' => 'Pattern not found']);
            if ((int)$pat['item_id'] !== $d['output_item_id']) throw AppException::validation(['pattern_id' => 'That pattern belongs to another item']);
            if ($pat['school_id'] !== null) {
                if ($d['school_id'] !== null && $d['school_id'] !== (int)$pat['school_id']) {
                    throw AppException::validation(['school_id' => 'That pattern belongs to another school']);
                }
                $d['school_id'] ??= (int)$pat['school_id'];
            }
        }
        if ($d['size'] !== null && !Database::value('SELECT 1 FROM item_variants WHERE item_id = ? AND size = ?', [$d['output_item_id'], $d['size']])) {
            throw AppException::validation(['size' => $d['size'] . ' is not a size of ' . $item['name']]);
        }
        $trim = Stock::variant($d['trim_variant_id']);
        if ($trim['item_type'] !== 'accessory') throw AppException::validation(['trim_variant_id' => 'Choose an accessory item (button, thread, label, zip …)']);
        $dup = Database::value(
            'SELECT id FROM bom_trims WHERE output_item_id = ? AND school_id <=> ? AND pattern_id <=> ? AND size <=> ? AND trim_variant_id = ? AND id <> ? LIMIT 1',
            [$d['output_item_id'], $d['school_id'], $d['pattern_id'], $d['size'], $d['trim_variant_id'], $exceptId ?? 0]
        );
        if ($dup) throw AppException::conflict($trim['label'] . ' is already listed for ' . ($d['size'] !== null ? 'size ' . $d['size'] : 'every size') . ' of ' . $item['name'] . '. Edit that row instead.');
        return $d;
    }

    private static function trimRow(int $id): array
    {
        return Cast::row(Database::fetch(
            "SELECT t.*, i.name AS output_name, i.sku AS output_sku, i.item_type AS output_type, tv.variant_sku AS trim_sku, ti.name AS trim_name, ti.uom AS trim_uom,
                    sc.name AS school_name, pt.code AS pattern_code, pt.name AS pattern_name,
                    COALESCE((SELECT SUM(b.on_hand - b.reserved) FROM stock_balances b JOIN locations l ON l.id = b.location_id WHERE b.variant_id = t.trim_variant_id AND l.type = 'warehouse'), 0) AS warehouse_stock
               FROM bom_trims t JOIN items i ON i.id = t.output_item_id JOIN item_variants tv ON tv.id = t.trim_variant_id JOIN items ti ON ti.id = tv.item_id
               LEFT JOIN schools sc ON sc.id = t.school_id LEFT JOIN patterns pt ON pt.id = t.pattern_id WHERE t.id = ?", [$id]
        ), ['qty_per_piece', 'warehouse_stock'], ['is_active'], ['output_item_id', 'school_id', 'pattern_id', 'trim_variant_id']);
    }

    /**
     * The trims a piece of this size takes: pattern+school-specific rows first, falling back to generic rows for the garment/size;
     * a more specific row overrides a generic row for the same trim.
     * @return array<int, array{trim_variant_id:int, qty_per_piece:float, label:string, uom:string, notes:?string, size:?string, school_id:?int, pattern_id:?int}>
     */
    public static function trimsFor(int $itemId, ?string $size, ?int $schoolId = null, ?int $patternId = null): array
    {
        $sql = 'SELECT id, trim_variant_id, qty_per_piece, notes, size, school_id, pattern_id
                  FROM bom_trims
                 WHERE output_item_id = ? AND is_active = 1
                   AND (size IS NULL OR size <=> ?)
                   AND (school_id IS NULL OR school_id <=> ?)';
        $params = [$itemId, $size, $schoolId];
        $order = '';
        if ($patternId) {
            $sql .= ' AND (pattern_id = ? OR pattern_id IS NULL)';
            $params[] = $patternId;
            $order = '(pattern_id IS NOT NULL) DESC, ';
        } else {
            $sql .= ' AND pattern_id IS NULL';
        }
        $rows = Database::fetchAll($sql . " ORDER BY {$order}(school_id IS NOT NULL) DESC, (size IS NOT NULL) DESC, id", $params);
        $out = [];
        foreach ($rows as $r) {
            $vid = (int)$r['trim_variant_id'];
            if (isset($out[$vid])) continue;
            $v = Stock::variant($vid);
            $out[$vid] = [
                'trim_variant_id' => $vid,
                'qty_per_piece' => (float)$r['qty_per_piece'],
                'label' => $v['label'],
                'uom' => $v['uom'],
                'notes' => $r['notes'],
                'size' => $r['size'],
                'school_id' => $r['school_id'] !== null ? (int)$r['school_id'] : null,
                'pattern_id' => $r['pattern_id'] !== null ? (int)$r['pattern_id'] : null,
            ];
        }
        return array_values($out);
    }

    /**
     * Trims a size mix needs: pieces × quantity per piece, summed over the sizes and rounded UP for trims counted in whole units.
     * @param array<int, array{size:?string, qty:float}> $lines
     * @return array<int, float> trim variant id => quantity
     */
    public static function trimRequirement(int $itemId, array $lines, ?int $schoolId = null, ?int $patternId = null): array
    {
        $need = [];
        foreach ($lines as $l) {
            if ((float)$l['qty'] <= 0) continue;
            $size = isset($l['size']) && $l['size'] !== '' ? (string)$l['size'] : null;
            foreach (self::trimsFor($itemId, $size, $schoolId, $patternId) as $t) {
                $need[$t['trim_variant_id']] = ($need[$t['trim_variant_id']] ?? 0.0) + $t['qty_per_piece'] * (float)$l['qty'];
            }
        }
        foreach ($need as $vid => $q) {
            $whole = Stock::variant($vid)['uom'] !== 'm';
            $need[$vid] = $whole ? (float)ceil(round($q, 6)) : round($q, 3);
        }
        return $need;
    }

    private static function cleanSlabs(array $slabs, string $field): array
    {
        $out = [];
        foreach ($slabs as $sl) {
            $q = (int)($sl['min_qty'] ?? 0);
            $m = (float)($sl['metres_per_pc'] ?? 0);
            if ($q <= 1 && $m <= 0) continue;
            if ($q < 2 || $m <= 0 || $m > 1000) throw AppException::validation([$field => 'A slab needs "from" pieces (2 or more) and metres per piece']);
            $out[$q] = ['min_qty' => $q, 'metres_per_pc' => round($m, 3)];
        }
        ksort($out);
        return array_values($out);
    }

    /**
     * The standard in force for a size: school-specific before generic, the size's own row before its size group's
     * row before an every-size row. With a pattern, that pattern's rows come first and other patterns' rows are left
     * out; rows with no pattern are the fallback. A size-group row applies only to the sizes of its group.
     */
    public static function activeFor(int $itemId, ?string $size, ?int $schoolId, ?int $patternId = null, int $componentNo = 1, ?string $asOf = null, bool $strictPattern = false): ?array
    {
        $period = $asOf === null ? "b.status = 'active' AND b.effective_from <= CURDATE()"
            : "b.status IN ('active','retired') AND b.effective_from <= DATE(?) AND b.created_at <= ?";
        $sql = "SELECT b.* FROM boms b WHERE $period AND b.output_item_id = ? AND b.component_no = $componentNo
                  AND (b.size IS NULL OR b.size = ?) AND (b.school_id IS NULL OR b.school_id <=> ?)
                  AND (b.size_group IS NULL OR EXISTS (SELECT 1 FROM pattern_sizes ps JOIN item_variants pv ON pv.id = ps.variant_id
                        WHERE ps.pattern_id = b.pattern_id AND ps.size_group = b.size_group AND pv.size <=> ?))";
        $params = array_merge($asOf === null ? [] : [$asOf, $asOf], [$itemId, $size, $schoolId, $size]);
        $order = '';
        if ($patternId) {
            $sql .= ' AND (b.pattern_id = ? OR b.pattern_id IS NULL)';
            $params[] = $patternId;
            $order = '(b.pattern_id IS NOT NULL) DESC, ';
        } elseif ($strictPattern) {
            $sql .= ' AND b.pattern_id IS NULL';
        } else {
            if ($schoolId !== null) {
                $sql .= ' AND (b.pattern_id IS NULL OR EXISTS (SELECT 1 FROM patterns p WHERE p.id = b.pattern_id AND (p.school_id IS NULL OR p.school_id <=> ?)))';
                $params[] = $schoolId;
            }
            $order = '(b.pattern_id IS NULL) DESC, ';
        }
        return Database::fetch($sql . " ORDER BY $order(b.school_id IS NOT NULL) DESC, (b.size IS NOT NULL) DESC, (b.size_group IS NOT NULL) DESC, b.effective_from DESC, b.version_no DESC LIMIT 1", $params);
    }

    /** Write a new version of a standard row; retire currently active superseded rows only once this version is effective. */
    public static function createVersion(Request $request, array $data, ?array $previous): array
    {
        $data += ['pattern_id' => null, 'size_group' => null, 'component_no' => 1, 'component' => null];
        $key = 'output_item_id = ? AND size <=> ? AND school_id <=> ? AND bom_type = ? AND pattern_id <=> ? AND size_group <=> ? AND component_no = ?';
        $keyParams = [$data['output_item_id'], $data['size'], $data['school_id'], $data['bom_type'], $data['pattern_id'], $data['size_group'], (int)$data['component_no']];
        $prevVersion = (int)Database::value("SELECT COALESCE(MAX(version_no),0) FROM boms WHERE $key", $keyParams);
        $data['version_no'] = $prevVersion + 1;
        $data['created_by'] = (int)$request->user['user_id'];
        $slabs = $data['slabs'] ?? [];
        unset($data['slabs']);
        if ($data['status'] === 'active') {
            $today = date('Y-m-d');
            if ((string)$data['effective_from'] <= $today) {
                Database::execute(
                    "UPDATE boms SET status = 'retired' WHERE $key AND status = 'active' AND (effective_from <= CURDATE() OR effective_from = ?)",
                    array_merge($keyParams, [$data['effective_from']])
                );
            } else {
                // Future version scheduled ahead: keep today's standard active until the future effective_from date arrives.
                Database::execute(
                    "UPDATE boms SET status = 'retired' WHERE $key AND status = 'active' AND effective_from = ?",
                    array_merge($keyParams, [$data['effective_from']])
                );
            }
        }
        $id = Database::insert('boms', $data);
        foreach ($slabs as $sl) Database::insert('bom_slabs', ['bom_id' => $id, 'min_qty' => $sl['min_qty'], 'metres_per_pc' => $sl['metres_per_pc']]);
        Audit::log($request, $previous ? 'bom_revised' : 'bom_created', 'boms', $id, $previous ? ['version' => $previous['version_no'], 'metres_per_pc' => $previous['metres_per_pc']] : null,
            ['version' => $data['version_no'], 'metres_per_pc' => $data['metres_per_pc']]);
        $row = Cast::row(Database::fetch('SELECT * FROM boms WHERE id = ?', [$id]), self::FLOATS, ['wastage_included'], ['version_no', 'pattern_id']);
        $row['slabs'] = $slabs;
        return $row;
    }

    private function read(Request $request): array
    {
        return self::validate($request->body(), allowSizeFabricOverride: true);
    }

    public static function validate(array $body, bool $allowSizeFabricOverride = false): array
    {
        $in = new Input($body);
        $data = [
            'bom_type'         => $in->enum('bom_type', ['uniform', 'cut_kit'], false, 'uniform'),
            'output_item_id'   => $in->int('output_item_id', true, 1, PHP_INT_MAX, 'Output item'),
            'size'             => $in->str('size', false, 20, 'Garment size'),
            'school_id'        => $in->int('school_id', false, 1),
            'input_variant_id' => $in->int('input_variant_id', true, 1, PHP_INT_MAX, 'Input fabric'),
            'metres_per_pc'    => $in->num('metres_per_pc', true, 0.001, 1000, 'Standard metres / pc'),
            'wastage_pct'      => $in->num('wastage_pct', false, 0, 100) ?? 0.0,
            'other_materials'  => $in->str('other_materials', false, 2000),
            'effective_from'   => $in->date('effective_from', true, 'Effective date'),
            'status'           => $in->enum('status', ['active', 'draft'], false, 'active'),
            'pattern_code'     => $in->str('pattern_code', false, 30, 'Pattern code'),
            'pattern_name'     => $in->str('pattern_name', false, 80, 'Pattern name'),
            'pattern_id'       => $in->int('pattern_id', false, 1),
            'size_group'       => $in->str('size_group', false, 30, 'Size group'),
            'wastage_included' => $in->bool('wastage_included', false) ? 1 : 0,
            'notes'            => $in->str('notes', false, 255),
            // A set cut from two fabrics (shirting + suiting): 1 is the main fabric, 2 and 3 the others (brief v2 I1).
            'component_no'     => $in->int('component_no', false, 1, 3, 'Fabric no.') ?? 1,
            'component'        => $in->str('component', false, 40, 'Fabric part'),
        ];
        $slabs = $in->rows('slabs', false, 10, 'slab');
        $in->done();
        $data['slabs'] = self::cleanSlabs($slabs, 'slabs');
        $out = Database::fetch('SELECT item_type FROM items WHERE id = ?', [$data['output_item_id']]);
        if (!$out) throw AppException::validation(['output_item_id' => 'Item not found']);
        if ($data['bom_type'] === 'uniform' && $out['item_type'] !== 'garment') throw AppException::validation(['output_item_id' => 'A uniform BOM makes a garment item']);
        if ($data['bom_type'] === 'cut_kit' && $out['item_type'] !== 'cut_kit') throw AppException::validation(['output_item_id' => 'A cut-piece rule makes a cut-kit item']);
        if (Stock::variant($data['input_variant_id'])['item_type'] !== 'fabric') throw AppException::validation(['input_variant_id' => 'Choose a fabric']);
        if ($data['size_group'] === '') $data['size_group'] = null;
        if ($data['component_no'] > 1 && $data['bom_type'] !== 'cut_kit') throw AppException::validation(['component_no' => 'Only a cut set is cut from more than one fabric']);
        if ($data['size_group'] !== null && ($data['size'] !== null && $data['size'] !== '' || !$data['pattern_id'])) {
            throw AppException::validation(['size_group' => 'A size group belongs to a pattern, and its row has no size of its own']);
        }
        if ($data['pattern_id']) {
            $p = Database::fetch('SELECT item_id, school_id, code, name, fabric_variant_id FROM patterns WHERE id = ?', [$data['pattern_id']]);
            if (!$p) throw AppException::validation(['pattern_id' => 'Pattern not found']);
            if ((int)$p['item_id'] !== (int)$data['output_item_id']) throw AppException::validation(['pattern_id' => 'The pattern makes another garment']);
            if ((int)$data['component_no'] === 1 && $p['fabric_variant_id'] !== null && (int)$p['fabric_variant_id'] !== (int)$data['input_variant_id']) {
                $patLabel = Stock::variant((int)$p['fabric_variant_id'])['label'];
                $bomLabel = Stock::variant((int)$data['input_variant_id'])['label'];
                if (!$allowSizeFabricOverride || ($data['size'] === null && $data['size_group'] === null)) {
                    throw AppException::validation([
                        'input_variant_id' => "Pattern '{$p['name']}' says {$patLabel}, not {$bomLabel}. Change the pattern's fabric first or choose {$patLabel}.",
                    ]);
                }
                if (!$in->bool('confirmed')) {
                    $size = $data['size_group'] !== null ? "Size group {$data['size_group']}" : "Size {$data['size']}";
                    throw new AppException("$size will use {$bomLabel}. The pattern uses {$patLabel}. Save with a different fabric?", 409, 'fabric_mismatch_warning');
                }
            }
            $data['pattern_code'] = $p['code'];
            $data['pattern_name'] = $p['name'];
            if ($p['school_id'] !== null) $data['school_id'] = (int)$p['school_id'];
        }
        return $data;
    }
}
