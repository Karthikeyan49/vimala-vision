<?php
declare(strict_types=1);

/**
 * SL-09 Measurements (requiremt2.md 6.3, docs/CUSTOMERS-MEASUREMENTS-PLAN.md §3–4).
 *
 *   GET  /measurement-fields                 the measurements each garment takes (a shirt and trousers differ)
 *   PUT  /measurement-fields                 { garment, fields:[{code?, label}] } — set a garment's list
 *   GET  /measurements                       records: school / client, person, class, garment, trial and final size, fit
 *   GET  /measurements/person/{customerId}   a person's garments (with patterns, sizes and fields) and their records
 *   GET  /measurements/{id}                  one record and the person's history for the garment
 *   POST /measurements                       { customer_id, season?, measured_on?, measured_by?, approve?, garments:[…] }
 *   PUT  /measurements/{id}                  a draft, changed
 *   POST /measurements/{id}/approve          the final approved record: the one approved before is superseded
 *   POST /measurements/{id}/cancel           { reason }
 *   GET  /measurements/summary               pieces by class, boy / girl, garment, pattern, size and fit (standard,
 *                                            alteration, custom), for a school or client and season
 *   POST /measurements/order                 approved records not yet ordered → one sales order (draft) whose lines carry
 *                                            the fit and pattern, each record linked to its line
 *   GET  /sales-orders/{id}/measurements     the job sheet: each line's people, sizes, measurements and instructions
 *
 * A person's measurement is a record per garment. A changed measurement is a new record; approving it supersedes
 * the one approved before, so the history stays and exactly one record is the final approved one.
 */
class MeasurementController
{
    public const FITS = ['standard', 'alteration', 'custom'];
    private const SORT = ['measured' => 'm.measured_on', 'no' => 'm.record_no', 'name' => 'st.name', 'class' => 'm.class_name', 'item' => 'i.name', 'status' => 'm.status'];

    // ── Fields per garment ─────────────────────────────────────────────────────────────────────

    /** @return array<int, array{code: string, label: string}> the measurement fields of an item's garment ('*' when it has no list of its own). */
    public static function fieldsFor(int $itemId): array
    {
        static $cache = [];
        if (isset($cache[$itemId])) return $cache[$itemId];
        $garment = mb_strtolower(trim((string)Database::value('SELECT category FROM items WHERE id = ?', [$itemId])));
        $rows = Database::fetchAll('SELECT code, label FROM measurement_fields WHERE garment = ? AND is_active = 1 ORDER BY sort, id', [$garment]);
        if (!$rows) $rows = Database::fetchAll("SELECT code, label FROM measurement_fields WHERE garment = '*' AND is_active = 1 ORDER BY sort, id");
        return $cache[$itemId] = $rows;
    }

    /**
     * {code: value} measurements of a body, checked against the garment's fields (inches or cm as the business
     * measures; 0–300). Blank values are left out. Errors collect on $in under "$key.$code".
     */
    public static function readValues(Input $in, string $key, int $itemId): array
    {
        $raw = $in->raw($key);
        if ($raw === null || $raw === '' || $raw === []) return [];
        if (!is_array($raw)) { $in->fail($key, 'Measurements must be a list of values'); return []; }
        $known = $itemId ? array_column(self::fieldsFor($itemId), 'label', 'code') : [];
        $out = [];
        foreach ($raw as $code => $v) {
            $code = (string)$code;
            if ($v === null || $v === '') continue;
            if ($known && !isset($known[$code]) && !in_array($code, ['chest', 'waist', 'length', 'sleeve'], true)) { $in->fail("$key.$code", "$code is not a measurement of this garment"); continue; }
            if (!is_numeric($v) || (float)$v < 0 || (float)$v > 300) { $in->fail("$key.$code", ($known[$code] ?? $code) . ' must be a number from 0 to 300'); continue; }
            $out[$code] = round((float)$v, 2);
        }
        return $out;
    }

    public static function decode(?string $json): array
    {
        if ($json === null || $json === '') return [];
        $v = json_decode($json, true);
        return is_array($v) ? array_filter($v, fn($x) => $x !== null) : [];
    }

    // GET /measurement-fields
    public function fields(Request $request): void
    {
        $rows = Database::fetchAll('SELECT garment, code, label, sort FROM measurement_fields WHERE is_active = 1 ORDER BY garment = \'*\' DESC, garment, sort, id');
        $out = [];
        foreach ($rows as $r) $out[$r['garment']][] = ['code' => $r['code'], 'label' => $r['label']];
        $cats = Database::fetchColumn("SELECT DISTINCT LOWER(category) FROM items WHERE item_type = 'garment' AND is_active = 1 ORDER BY 1");
        Response::success(['garments' => array_map(fn($g) => ['garment' => $g, 'fields' => $out[$g]], array_keys($out)), 'categories' => $cats]);
    }

    // PUT /measurement-fields { garment, fields:[{code?, label}] } — the garment's list, in order; fields left out are retired.
    public function saveFields(Request $request): void
    {
        $in = new Input($request->body());
        $garment = mb_strtolower((string)$in->str('garment', true, 60, 'Garment'));
        $fields = [];
        foreach ($in->rows('fields', true, 30, 'measurement') as $i => $r) {
            $li = new Input($r);
            $label = $li->str('label', true, 60, 'Measurement');
            $code = $li->str('code', false, 30) ?? ($label !== null ? trim((string)preg_replace('/[^a-z0-9]+/', '_', mb_strtolower($label)), '_') : null);
            $in->absorb($li, "fields.$i");
            if ($code === '' || $code === null) { $in->fail("fields.$i.label", 'Give the measurement a name'); continue; }
            if (isset($fields[$code])) { $in->fail("fields.$i.label", "$label is listed twice"); continue; }
            $fields[$code] = $label;
        }
        $in->done();
        Database::transaction(function () use ($request, $garment, $fields) {
            Database::execute('UPDATE measurement_fields SET is_active = 0 WHERE garment = ?', [$garment]);
            $n = 0;
            foreach ($fields as $code => $label) {
                $n += 10;
                Database::execute('INSERT INTO measurement_fields (garment, code, label, sort, is_active) VALUES (?, ?, ?, ?, 1) ON DUPLICATE KEY UPDATE label = VALUES(label), sort = VALUES(sort), is_active = 1', [$garment, $code, $label, $n]);
            }
            Audit::log($request, 'measurement_fields_saved', 'measurement_fields', 0, null, ['garment' => $garment, 'fields' => array_keys($fields)]);
        });
        Response::success(null, 'Measurements for ' . ($garment === '*' ? 'other garments' : $garment) . ' saved');
    }

    // ── Records ────────────────────────────────────────────────────────────────────────────────

    private const LIST_COLS = "m.id, m.record_no, m.customer_id, st.name AS person_name, st.kind, st.phone, st.student_code, m.school_id, sc.name AS school_name, m.party_id, cp.name AS client_name,
        m.class_name, m.gender, m.season, m.item_id, i.name AS item_name, i.category, m.pattern_id, p.name AS pattern_name, tv.size AS trial_size, fv.size AS final_size,
        m.trial_variant_id, m.final_variant_id, m.fit_type, m.qty, m.status, m.measured_on, m.measured_by, m.instructions, m.so_id, so.so_no, m.version";
    private const LIST_FROM = 'FROM measurement_records m JOIN students st ON st.id = m.customer_id JOIN items i ON i.id = m.item_id
        LEFT JOIN schools sc ON sc.id = m.school_id LEFT JOIN parties cp ON cp.id = m.party_id LEFT JOIN patterns p ON p.id = m.pattern_id
        LEFT JOIN item_variants tv ON tv.id = m.trial_variant_id LEFT JOIN item_variants fv ON fv.id = m.final_variant_id LEFT JOIN sales_orders so ON so.id = m.so_id';

    // GET /measurements?status=current|draft|approved|ordered|all&school_id=&party_id=&customer_id=&season=&fit_type=&item_id=&class=&gender=&search=
    public function index(Request $request): void
    {
        [$where, $params] = self::filters($request);
        $status = (string)$request->query('status', 'current');
        $where .= match ($status) {
            'draft' => " AND m.status = 'draft'",
            'approved' => " AND m.status = 'approved' AND m.so_id IS NULL",
            'ordered' => " AND m.status = 'approved' AND m.so_id IS NOT NULL",
            'all' => '',
            default => " AND m.status IN ('draft','approved')",
        };
        if (($search = trim((string)$request->query('search', ''))) !== '') {
            $digits = Phone::searchDigits($search);
            $where .= ' AND (st.name LIKE ?' . ($digits !== null ? ' OR st.phone LIKE ?' : '') . ' OR m.record_no = ? OR st.admission_no = ?)';
            array_push($params, "%$search%");
            if ($digits !== null) $params[] = "%$digits%";
            array_push($params, $search, $search);
        }
        [$rows, $pg] = ListQuery::run($request, self::LIST_COLS, self::LIST_FROM . $where, $params, self::SORT, 'measured', 'desc');
        [$cw, $cp] = self::filters($request);
        $c = Database::fetch("SELECT SUM(m.status = 'draft') AS d, SUM(m.status = 'approved' AND m.so_id IS NULL) AS a, SUM(m.status = 'approved' AND m.so_id IS NOT NULL) AS o, COUNT(*) AS t " . self::LIST_FROM . $cw, $cp);
        Response::paginated(self::castRows($rows), $pg, 200, ['summary' => ['counts' => ['draft' => (int)$c['d'], 'approved' => (int)$c['a'], 'ordered' => (int)$c['o'], 'current' => (int)$c['d'] + (int)$c['a'] + (int)$c['o'], 'all' => (int)$c['t']]]]);
    }

    /** @return array{0: string, 1: array} WHERE and params of the list / summary filters (status apart). */
    private static function filters(Request $request): array
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        foreach (['school_id' => 'm.school_id', 'party_id' => 'm.party_id', 'customer_id' => 'm.customer_id', 'item_id' => 'm.item_id', 'pattern_id' => 'm.pattern_id'] as $q => $col) {
            if ($v = (int)$request->query($q, 0)) { $where .= " AND $col = ?"; $params[] = $v; }
        }
        foreach (['season' => 'm.season', 'class' => 'm.class_name', 'gender' => 'm.gender', 'fit_type' => 'm.fit_type'] as $q => $col) {
            if (($v = trim((string)$request->query($q, ''))) !== '') { $where .= " AND $col = ?"; $params[] = $v; }
        }
        if ((string)$request->query('kind', '') === 'regular') $where .= ' AND m.school_id IS NULL AND m.party_id IS NULL';
        return [$where, $params];
    }

    private static function castRows(array $rows): array
    {
        return Cast::rows($rows, ['qty'], [], ['customer_id', 'school_id', 'party_id', 'item_id', 'pattern_id', 'trial_variant_id', 'final_variant_id', 'so_id', 'version']);
    }

    // GET /measurements/{id} — the record, its measurements with their labels, and the person's history for the garment.
    public function show(Request $request): void
    {
        $id = (int)$request->param('id');
        $r = Database::fetch('SELECT ' . self::LIST_COLS . ', m.measurements, m.cancel_reason, m.approved_at, au.name AS approved_by_name ' . self::LIST_FROM . ' LEFT JOIN users au ON au.user_id = m.approved_by WHERE m.id = ?', [$id]);
        if (!$r) throw AppException::notFound('Measurement');
        $r = self::castRows([$r])[0];
        $r['measurements'] = self::decode($r['measurements']);
        $r['fields'] = self::fieldsFor((int)$r['item_id']);
        $r['history'] = self::castRows(Database::fetchAll('SELECT ' . self::LIST_COLS . ', m.measurements ' . self::LIST_FROM . ' WHERE m.customer_id = ? AND m.item_id = ? ORDER BY m.measured_on DESC, m.id DESC', [$r['customer_id'], $r['item_id']]));
        foreach ($r['history'] as &$h) $h['measurements'] = self::decode($h['measurements']);
        Response::success($r);
    }

    /**
     * GET /measurements/person/{customerId} — what is needed to measure a person: their school or client, class and
     * boy / girl, the garments they wear (with the pattern their class group wears, its sizes and the garment's
     * measurement fields), and their current records.
     */
    public function person(Request $request): void
    {
        $cid = (int)$request->param('customerId');
        $p = Database::fetch('SELECT s.id, s.kind, s.name, s.phone, s.school_id, sc.name AS school_name, sc.season, s.party_id, cp.name AS client_name, s.class_name, s.gender, s.department, s.designation, s.admission_no
              FROM students s LEFT JOIN schools sc ON sc.id = s.school_id LEFT JOIN parties cp ON cp.id = s.party_id WHERE s.id = ?', [$cid]);
        if (!$p) throw AppException::notFound('Customer');
        $p = Cast::row($p, [], [], ['id', 'school_id', 'party_id']);
        Response::success(['person' => $p, 'garments' => self::garmentsFor($p), 'records' => self::current($cid)]);
    }

    /** The garments a person is measured for: their school's or client's, or the general ones for a regular customer. */
    private static function garmentsFor(array $p): array
    {
        if ($p['school_id']) {
            $params = SchoolHubController::schoolItemIds($p['school_id']);
            if (!$params) return [];
            $where = 'i.id IN (' . Database::placeholders($params) . ')';
        }
        elseif ($p['party_id']) { $where = 'i.party_id = ?'; $params = [$p['party_id']]; }
        else { $where = 'i.school_id IS NULL AND i.party_id IS NULL'; $params = []; }
        $items = Database::fetchAll("SELECT i.id, i.name, i.sku, i.category, i.wearer, i.class_range FROM items i WHERE $where AND i.item_type = 'garment' AND i.is_active = 1 ORDER BY i.name LIMIT 200", $params);
        $out = [];
        [$class] = ClassLabels::split($p['class_name']);
        $gender = ['male' => 'boys', 'female' => 'girls'][$p['gender'] ?? ''] ?? null;
        foreach ($items as $i) {
            $iid = (int)$i['id'];
            $patterns = Database::fetchAll('SELECT id, name, code FROM patterns WHERE item_id = ? AND is_active = 1 AND (school_id <=> ? OR school_id IS NULL) ORDER BY school_id IS NULL, priority, id', [$iid, $p['school_id']]);
            foreach ($patterns as &$pattern) {
                $groups = Database::fetchAll('SELECT pg.classes, pg.gender, gs.variant_id FROM pattern_groups pg
                    LEFT JOIN pattern_group_sizes gs ON gs.group_id = pg.id WHERE pg.pattern_id = ?', [$pattern['id']]);
                $suggested = [];
                foreach ($groups as $group) {
                    if ($group['variant_id'] === null || ($class !== '' && !in_array($class, explode(',', $group['classes']), true))) continue;
                    if ($gender !== null && !in_array($group['gender'], ['both', $gender], true)) continue;
                    $suggested[] = (int)$group['variant_id'];
                }
                if (!$groups) $suggested = array_map('intval', Database::fetchColumn('SELECT variant_id FROM pattern_sizes WHERE pattern_id = ?', [$pattern['id']]));
                $pattern['suggested_size_ids'] = array_values(array_unique($suggested));
            }
            unset($pattern);
            $out[] = [
                'item_id' => $iid, 'name' => $i['name'], 'sku' => $i['sku'], 'category' => $i['category'], 'wearer' => $i['wearer'], 'class_range' => $i['class_range'],
                'sizes' => Cast::rows(Database::fetchAll('SELECT id, size FROM item_variants WHERE item_id = ? AND is_active = 1 ORDER BY sort_order, id', [$iid]), [], [], ['id']),
                'patterns' => Cast::rows($patterns, [], [], ['id']),
                'pattern_id' => ClassLabels::patternFor($p['school_id'], $iid, $p['class_name'], $p['gender']),
                'fields' => self::fieldsFor($iid),
            ];
        }
        return $out;
    }

    /** A person's current records (drafts and approved), newest first. */
    private static function current(int $cid): array
    {
        $rows = self::castRows(Database::fetchAll('SELECT ' . self::LIST_COLS . ', m.measurements ' . self::LIST_FROM . " WHERE m.customer_id = ? AND m.status IN ('draft','approved') ORDER BY m.measured_on DESC, m.id DESC", [$cid]));
        foreach ($rows as &$r) $r['measurements'] = self::decode($r['measurements']);
        return $rows;
    }

    /** One garment of a measurement body, checked for shape. */
    private static function readGarment(Input $in, int $itemId): array
    {
        $g = [
            'item_id'          => $itemId,
            'pattern_id'       => $in->int('pattern_id', false, 1),
            'trial_variant_id' => $in->int('trial_variant_id', false, 1),
            'final_variant_id' => $in->int('final_variant_id', false, 1),
            'fit_type'         => $in->enum('fit_type', self::FITS, false, 'standard', 'Fit'),
            'instructions'     => $in->str('instructions', false, 500, 'Instructions'),
            'qty'              => $in->num('qty', false, 1, 100, 'Pieces') ?? 1.0,
            'cloth_metres'     => $in->num('cloth_metres', false, 0.05, 50, 'Cloth for one piece'),
        ];
        $g['measurements'] = self::readValues($in, 'measurements', $itemId);
        if ($g['fit_type'] === 'standard') $g['cloth_metres'] = null;
        return $g;
    }

    /** Check a garment against the data: sizes belong to the garment, the pattern makes it; a custom piece has measurements. */
    private static function checkGarment(array $g, string $prefix, bool $approving): void
    {
        $item = Database::fetch("SELECT id, name, item_type FROM items WHERE id = ?", [$g['item_id']]);
        if (!$item || $item['item_type'] !== 'garment') throw AppException::validation(["$prefix.item_id" => 'Choose a garment']);
        foreach (['trial_variant_id' => 'Trial size', 'final_variant_id' => 'Final size'] as $k => $label) {
            if ($g[$k] && (int)Database::value('SELECT item_id FROM item_variants WHERE id = ?', [$g[$k]]) !== (int)$item['id']) throw AppException::validation(["$prefix.$k" => "$label is not a size of " . $item['name']]);
        }
        if ($g['pattern_id'] && (int)Database::value('SELECT item_id FROM patterns WHERE id = ?', [$g['pattern_id']]) !== (int)$item['id']) throw AppException::validation(["$prefix.pattern_id" => 'The pattern makes another garment']);
        if ($g['fit_type'] === 'custom' && !$g['measurements']) throw AppException::validation(["$prefix.measurements" => 'A custom-stitched piece needs the measurements']);
        if ($g['fit_type'] === 'alteration' && !$g['measurements'] && !$g['instructions']) throw AppException::validation(["$prefix.instructions" => 'Say what to alter, or give the measurements']);
        if ($approving && !$g['final_variant_id']) throw AppException::validation(["$prefix.final_variant_id" => 'Choose the final size before approving (for a custom piece, the size it is cut from)']);
    }

    /**
     * POST /measurements  (Idempotency-Key required)
     * { customer_id, season?, measured_on?, measured_by?, approve?, garments:[{item_id, pattern_id?, trial_variant_id?,
     *   final_variant_id?, fit_type?, measurements?: {code: value}, instructions?, qty?}] }
     * The person's school or client, class and boy / girl are kept on each record as they are now.
     */
    public function store(Request $request): void
    {
        $in = new Input($request->body());
        $cid = $in->int('customer_id', true, 1, PHP_INT_MAX, 'Person');
        $season = $in->str('season', false, 20, 'Season');
        $on = $in->date('measured_on', false, 'Measured on') ?? date('Y-m-d');
        $by = $in->str('measured_by', false, 80, 'Measured by');
        $approve = $in->bool('approve');
        $garments = [];
        foreach ($in->rows('garments', true, 30, 'garment') as $i => $r) {
            $li = new Input($r);
            $item = $li->int('item_id', true, 1, PHP_INT_MAX, 'Garment');
            $garments[] = self::readGarment($li, $item ?? 0);
            $in->absorb($li, "garments.$i");
        }
        $in->done();
        $p = Database::fetch('SELECT s.*, sc.season AS school_season FROM students s LEFT JOIN schools sc ON sc.id = s.school_id WHERE s.id = ?', [$cid]);
        if (!$p) throw AppException::validation(['customer_id' => 'Person not found']);
        foreach ($garments as $i => &$g) {
            $g['pattern_id'] ??= ClassLabels::patternFor($p['school_id'] !== null ? (int)$p['school_id'] : null, $g['item_id'], $p['class_name'], $p['gender']);
            self::checkGarment($g, "garments.$i", $approve);
        }
        unset($g);
        Idempotency::run($request, 'measurements.create', function () use ($request, $p, $garments, $season, $on, $by, $approve) {
            $ids = [];
            foreach ($garments as $g) {
                $id = Database::insert('measurement_records', [
                    'record_no' => Sequence::next('measurement'), 'customer_id' => (int)$p['id'], 'school_id' => $p['school_id'], 'party_id' => $p['party_id'],
                    'class_name' => $p['class_name'], 'gender' => $p['gender'], 'season' => $season ?? $p['school_season'],
                    'item_id' => $g['item_id'], 'pattern_id' => $g['pattern_id'], 'trial_variant_id' => $g['trial_variant_id'], 'final_variant_id' => $g['final_variant_id'],
                    'fit_type' => $g['fit_type'], 'measurements' => $g['measurements'] ? json_encode($g['measurements']) : null, 'instructions' => $g['instructions'],
                    'qty' => $g['qty'], 'cloth_metres' => $g['cloth_metres'], 'measured_on' => $on, 'measured_by' => $by, 'created_by' => (int)$request->user['user_id'],
                ]);
                Audit::log($request, 'measurement_taken', 'measurement_records', $id, null, ['customer_id' => (int)$p['id'], 'item_id' => $g['item_id'], 'fit' => $g['fit_type']]);
                if ($approve) self::approveRow($request, $id);
                $ids[] = $id;
            }
            // 13: a boy measured for a girls' garment is usually a wrong pick; say so, do not stop the counter.
            $odd = [];
            foreach ($garments as $g) {
                $i = Database::fetch('SELECT name, wearer FROM items WHERE id = ?', [$g['item_id']]);
                $for = ProductionPlans::wearerGender($i['wearer'] ?? null);
                if ($for !== null && in_array($p['gender'], ['male', 'female'], true) && $for !== ($p['gender'] === 'male' ? 'boys' : 'girls')) $odd[] = $i['name'] . " is a $for' garment";
            }
            $msg = ($odd ? 'Please check: ' . implode(', ', $odd) . ', and ' . $p['name'] . ' is a ' . ($p['gender'] === 'male' ? 'boy' : 'girl') . '. ' : '') . count($ids) . ' garment'. (count($ids) === 1 ? '' : 's') . ' measured for ' . $p['name'] . ($approve ? ' and approved' : ' (draft)');
            return [['ids' => $ids, 'records' => self::current((int)$p['id'])], $msg, 201];
        }, true);
    }

    // PUT /measurements/{id} { pattern_id?, trial_variant_id?, final_variant_id?, fit_type?, measurements?, instructions?, qty?, measured_by?, measured_on?, version }
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $itemId = (int)Database::value('SELECT item_id FROM measurement_records WHERE id = ?', [$id]);
        if (!$itemId) throw AppException::notFound('Measurement');
        $g = self::readGarment($in, $itemId);
        $by = $in->str('measured_by', false, 80, 'Measured by');
        $on = $in->date('measured_on', false, 'Measured on');
        $loaded = EditVersion::from($request->body());
        $in->done();
        self::checkGarment($g, 'record', false);
        Idempotency::run($request, 'measurements.update', function () use ($request, $id, $g, $by, $on, $loaded) {
            $row = Database::fetch('SELECT * FROM measurement_records WHERE id = ? FOR UPDATE', [$id]);
            EditVersion::assert($row, $loaded, 'Measurement ' . $row['record_no']);
            if ($row['status'] !== 'draft') throw AppException::invalidState('Only a draft is changed. To change an approved measurement, take a new one: approving it keeps this one in the history.');
            $set = ['pattern_id' => $g['pattern_id'] ?? $row['pattern_id'], 'trial_variant_id' => $g['trial_variant_id'], 'final_variant_id' => $g['final_variant_id'], 'fit_type' => $g['fit_type'],
                    'measurements' => $g['measurements'] ? json_encode($g['measurements']) : null, 'instructions' => $g['instructions'], 'qty' => $g['qty'], 'cloth_metres' => $g['cloth_metres']];
            if ($by !== null) $set['measured_by'] = $by;
            if ($on !== null) $set['measured_on'] = $on;
            [$old, $new] = Audit::diff($row, $set);
            EditVersion::update('measurement_records', $set, $id, (int)$row['version'], 'Measurement ' . $row['record_no']);
            if ($new) Audit::log($request, 'measurement_changed', 'measurement_records', $id, $old, $new);
            return [['records' => self::current((int)$row['customer_id'])], 'Measurement saved'];
        });
    }

    // POST /measurements/{id}/approve — this record becomes the person's final approved one for the garment.
    public function approve(Request $request): void
    {
        $id = (int)$request->param('id');
        $cid = Database::transaction(function () use ($request, $id) {
            $row = Database::fetch('SELECT * FROM measurement_records WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Measurement');
            if ($row['status'] !== 'draft') throw AppException::invalidState('This measurement is ' . $row['status'] . '.');
            $g = ['item_id' => (int)$row['item_id'], 'pattern_id' => $row['pattern_id'], 'trial_variant_id' => $row['trial_variant_id'], 'final_variant_id' => $row['final_variant_id'],
                  'fit_type' => $row['fit_type'], 'measurements' => self::decode($row['measurements']), 'instructions' => $row['instructions']];
            self::checkGarment($g, 'record', true);
            self::approveRow($request, $id);
            return (int)$row['customer_id'];
        });
        Response::success(['records' => self::current($cid)], 'Approved: this is now the final measurement');
    }

    /** Approve a draft (in the caller's transaction): the one approved before for the person and garment (and pattern) is superseded. */
    private static function approveRow(Request $request, int $id): void
    {
        $row = Database::fetch('SELECT * FROM measurement_records WHERE id = ?', [$id]);
        $old = Database::fetchAll("SELECT id, so_id FROM measurement_records WHERE customer_id = ? AND item_id = ? AND pattern_id <=> ? AND status = 'approved' AND id <> ? FOR UPDATE",
            [$row['customer_id'], $row['item_id'], $row['pattern_id'], $id]);
        foreach ($old as $o) {
            // A record already on an order stays approved there: the order was made from it. The new one is for what comes next.
            if ($o['so_id']) continue;
            Database::execute("UPDATE measurement_records SET status = 'superseded', version = version + 1 WHERE id = ?", [$o['id']]);
        }
        Database::execute("UPDATE measurement_records SET status = 'approved', approved_by = ?, approved_at = NOW(), version = version + 1 WHERE id = ?", [(int)$request->user['user_id'], $id]);
        Audit::log($request, 'measurement_approved', 'measurement_records', $id, null, ['superseded' => array_column($old, 'id')]);
    }

    // POST /measurements/{id}/cancel { reason }
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        $cid = Database::transaction(function () use ($request, $id, $reason) {
            $row = Database::fetch('SELECT * FROM measurement_records WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('Measurement');
            if (!in_array($row['status'], ['draft', 'approved'], true)) throw AppException::invalidState('This measurement is ' . $row['status'] . '.');
            if ($row['so_id'] && Database::value("SELECT 1 FROM sales_orders WHERE id = ? AND status <> 'cancelled'", [$row['so_id']])) {
                throw AppException::invalidState('This measurement is on order ' . Database::value('SELECT so_no FROM sales_orders WHERE id = ?', [$row['so_id']]) . '. Change the order first.');
            }
            Database::execute("UPDATE measurement_records SET status = 'cancelled', cancel_reason = ?, version = version + 1 WHERE id = ?", [$reason, $id]);
            Audit::log($request, 'measurement_cancelled', 'measurement_records', $id, null, ['reason' => $reason]);
            return (int)$row['customer_id'];
        });
        Response::success(['records' => self::current($cid)], 'Measurement cancelled');
    }

    // ── Summaries and orders ───────────────────────────────────────────────────────────────────

    /**
     * GET /measurements/summary?school_id=|party_id=|kind=regular&season=&status=approved|current&class=&gender=&item_id=
     * Pieces per class, boy / girl, garment, pattern, size and fit — the individual rows are on GET /measurements.
     * Also the totals by each of those, so purchasing, cutting, stitching and delivery read one set of figures.
     */
    public function summary(Request $request): void
    {
        [$where, $params] = self::filters($request);
        $status = (string)$request->query('status', 'approved');
        $where .= $status === 'current' ? " AND m.status IN ('draft','approved')" : " AND m.status = 'approved'";
        $rows = Database::fetchAll(
            "SELECT m.class_name, m.gender, m.item_id, i.name AS item_name, m.pattern_id, p.name AS pattern_name, m.final_variant_id AS variant_id, fv.size, fv.sort_order,
                    m.fit_type, SUM(m.qty) AS qty, COUNT(DISTINCT m.customer_id) AS people, SUM(m.so_id IS NOT NULL) AS ordered, SUM(m.so_id IS NULL) AS not_ordered, COALESCE(SUM(IF(m.so_id IS NULL, m.qty, 0)), 0) AS not_ordered_qty
               FROM measurement_records m JOIN items i ON i.id = m.item_id LEFT JOIN patterns p ON p.id = m.pattern_id LEFT JOIN item_variants fv ON fv.id = m.final_variant_id
               $where GROUP BY m.class_name, m.gender, m.item_id, i.name, m.pattern_id, p.name, m.final_variant_id, fv.size, fv.sort_order, m.fit_type", $params);
        $rows = Cast::rows($rows, ['qty', 'not_ordered_qty'], [], ['item_id', 'pattern_id', 'variant_id', 'people', 'ordered', 'not_ordered', 'sort_order']);
        usort($rows, fn($a, $b) => [$a['item_name'], (string)$a['pattern_name'], ClassLabels::rank(ClassLabels::split($a['class_name'])[0]), (string)$a['class_name'], (string)$a['gender'], $a['sort_order'] ?? 999, (string)$a['size']]
            <=> [$b['item_name'], (string)$b['pattern_name'], ClassLabels::rank(ClassLabels::split($b['class_name'])[0]), (string)$b['class_name'], (string)$b['gender'], $b['sort_order'] ?? 999, (string)$b['size']]);
        $by = function (callable $key) use ($rows): array {
            $out = [];
            foreach ($rows as $r) { $k = $key($r); $out[$k] = ($out[$k] ?? 0) + $r['qty']; }
            return $out;
        };
        $people = (int)Database::value("SELECT COUNT(DISTINCT m.customer_id) FROM measurement_records m $where", $params);
        Response::success([
            'rows' => $rows, 'people' => $people, 'pieces' => array_sum(array_column($rows, 'qty')),
            'by_fit' => $by(fn($r) => $r['fit_type']) + ['standard' => 0, 'alteration' => 0, 'custom' => 0],
            'by_class' => $by(fn($r) => (string)($r['class_name'] ?? '')),
            'by_gender' => $by(fn($r) => (string)($r['gender'] ?? '')),
            'by_item' => $by(fn($r) => $r['item_name'] . ($r['pattern_name'] ? ' · ' . $r['pattern_name'] : '')),
            'by_size' => $by(fn($r) => $r['item_name'] . ' ' . ($r['size'] ?? 'no size')),
            'not_sized' => array_sum(array_map(fn($r) => $r['variant_id'] ? 0 : $r['qty'], $rows)),
        ]);
    }

    /** The party an order for a regular customer is billed to: the business's own "Counter customers" contact (made once). */
    public static function counterParty(): int
    {
        $id = Database::value("SELECT id FROM parties WHERE code = 'COUNTER'");
        if ($id) return (int)$id;
        return Database::insert('parties', ['code' => 'COUNTER', 'name' => 'Counter customers', 'is_customer' => 1, 'gst_registration' => 'consumer', 'notes' => 'Orders of regular customers (made to measure): the person is on the order.']);
    }

    /**
     * POST /measurements/order  (Idempotency-Key required)
     * { school_id? | party_id? | customer_id?, season?, ids?: [], fulfil_location_id, required_date, channel? }
     * Approved records not yet on an order become one draft sales order. Lines are by size, fit and pattern, with the
     * method from the item (made / bought) and the instructions counted; each record is linked to its line, so the job
     * sheet and the job card show the people and their measurements.
     */
    public function order(Request $request): void
    {
        $in = new Input($request->body());
        $school = $in->int('school_id', false, 1);
        $party = $in->int('party_id', false, 1);
        $person = $in->int('customer_id', false, 1);
        $season = $in->str('season', false, 20);
        $ids = array_values(array_filter(array_map('intval', (array)($in->raw('ids') ?? [])), fn($x) => $x > 0));
        $loc = $in->int('fulfil_location_id', true, 1, PHP_INT_MAX, 'Ship-from location');
        $required = $in->date('required_date', true, 'Required date');
        $billTo = $in->enum('bill_to', ['parent', 'school'], false, null, 'Billed to');
        $in->done();
        if (!$school && !$party && !$person && !$ids) throw AppException::validation(['school_id' => 'Choose the school, the client or the person']);
        Scope::assert($request, $loc);
        $where = "m.status = 'approved' AND m.so_id IS NULL";
        $params = [];
        if ($ids) { $where .= ' AND m.id IN (' . Database::placeholders($ids) . ')'; $params = array_merge($params, $ids); }
        if ($school) { $where .= ' AND m.school_id = ?'; $params[] = $school; }
        if ($party) { $where .= ' AND m.party_id = ?'; $params[] = $party; }
        if ($person) { $where .= ' AND m.customer_id = ?'; $params[] = $person; }
        if ($season) { $where .= ' AND m.season = ?'; $params[] = $season; }
        Idempotency::run($request, 'measurements.order', function () use ($request, $where, $params, $loc, $required, $school, $party, $person, $billTo) {
            $payer = $billTo;
            $recs = Database::fetchAll("SELECT m.* FROM measurement_records m WHERE $where FOR UPDATE", $params);
            if (!$recs) throw AppException::businessRule('There are no approved measurements left to order.');
            $schools = array_unique(array_map(fn($r) => (int)$r['school_id'], $recs));
            $clients = array_unique(array_map(fn($r) => (int)$r['party_id'], $recs));
            if (count($schools) > 1 || count($clients) > 1) throw AppException::businessRule('The measurements are for more than one school or client: order them one at a time.');
            $sid = $recs[0]['school_id'] !== null ? (int)$recs[0]['school_id'] : null;
            $pid = $recs[0]['party_id'] !== null ? (int)$recs[0]['party_id'] : null;
            $people = array_unique(array_map(fn($r) => (int)$r['customer_id'], $recs));
            $one = count($people) === 1 ? (int)$people[0] : null;
            // One child measured: the parent pays, collects at the shop and gives an advance. A whole class is billed to the school.
            $parent = $sid && $one && $payer !== 'school';
            if ($sid && $payer === 'parent' && !$one) throw AppException::businessRule('Parents are ordered one child at a time.');
            if ($parent) { $billTo = self::counterParty(); $channel = 'retail'; }
            elseif ($sid) {
                $billTo = Database::value('SELECT party_id FROM schools WHERE id = ?', [$sid]);
                if (!$billTo) throw AppException::businessRule('The school has no billing contact. Set it on the school (Schools & Sizes), then order.');
                $channel = 'school';
            } elseif ($pid) { $billTo = $pid; $channel = 'institution'; }
            else { $billTo = self::counterParty(); $channel = 'retail'; }
            if (!$sid && !$pid && !$one) throw AppException::businessRule('Regular customers are ordered one person at a time.');
            // Lines: one per size, fit and pattern; the item's sourcing gives the method.
            $groups = [];
            foreach ($recs as $r) {
                if (!$r['final_variant_id']) throw AppException::businessRule($r['record_no'] . ' has no final size.');
                $k = $r['final_variant_id'] . '|' . $r['fit_type'] . '|' . ($r['pattern_id'] ?? '') . '|' . ($r['cloth_metres'] !== null ? 'own' : '');
                $groups[$k] ??= ['variant_id' => (int)$r['final_variant_id'], 'fit_type' => $r['fit_type'], 'pattern_id' => $r['pattern_id'] !== null ? (int)$r['pattern_id'] : null, 'qty' => 0.0, 'ids' => [], 'notes' => 0];
                $groups[$k]['qty'] += (float)$r['qty'];
                $groups[$k]['cloth'] = ($groups[$k]['cloth'] ?? 0.0) + (float)$r['qty'] * (float)$r['cloth_metres'];
                $groups[$k]['ids'][] = (int)$r['id'];
                if ($r['instructions'] || $r['measurements']) $groups[$k]['notes']++;
            }
            $date = date('Y-m-d');
            $h = ['channel' => $channel, 'party_id' => (int)$billTo, 'school_id' => $sid, 'order_date' => $date];
            $raw = [];
            $priceQty = Pricing::quantities($groups);
            foreach ($groups as $gk => $g) {
                $v = Stock::variant($g['variant_id']);
                $p = Pricing::resolve($g['variant_id'], Pricing::channelFor($channel), $sid, (int)$billTo, $priceQty[$gk], $date);
                $rate = $p['rate'] ?? Database::value('SELECT base_rate FROM items WHERE id = ?', [$v['item_id']]);
                if ($rate === null) throw AppException::businessRule($v['label'] . ' has no price. Set a price rule or the item\'s rate, then order.');
                $raw[] = ['variant_id' => $g['variant_id'], 'qty' => $g['qty'], 'rate' => (float)$rate, 'discount_pct' => 0.0, 'override_reason' => null];
            }
            $priced = SalesOrderService::priceLines($h, $raw);
            $soNo = Sequence::next('sales_order');
            $name = $one ? Database::value('SELECT name FROM students WHERE id = ?', [$one]) : null;
            $soId = Database::insert('sales_orders', [
                'so_no' => $soNo, 'channel' => $channel, 'party_id' => (int)$billTo, 'school_id' => $sid, 'student_id' => $one && !$pid && ($parent || !$sid) ? $one : null,
                'origin_location_id' => $parent ? $loc : null, 'collect_location_id' => $parent ? $loc : null,
                'fulfil_location_id' => $loc, 'order_date' => $date, 'required_date' => $required, 'status' => 'draft',
                'subtotal' => $priced['subtotal'], 'tax_amount' => $priced['tax'], 'total' => round($priced['subtotal'] + $priced['tax'], 2),
                'notes' => 'From ' . count($recs) . ' approved measurement' . (count($recs) === 1 ? '' : 's') . ($name ? " of $name" : '') . '.',
                'created_by' => (int)$request->user['user_id'],
            ]);
            $i = 0;
            foreach ($groups as $g) {
                $sourcing = (string)Database::value('SELECT i.sourcing FROM items i JOIN item_variants v ON v.item_id = i.id WHERE v.id = ?', [$g['variant_id']]);
                $method = $g['fit_type'] === 'standard' ? ($sourcing === 'purchased' ? 'buy' : ($sourcing === 'both' ? 'stock' : 'make')) : ($sourcing === 'purchased' ? 'buy_process' : 'make');
                $note = $g['fit_type'] === 'standard' ? null : ($g['notes'] . ' ' . ($g['fit_type'] === 'custom' ? 'custom-measured' : 'to alter') . ' — see the job sheet');
                $lid = Database::insert('sales_order_lines', ['so_id' => $soId] + $priced['lines'][$i] + ['fulfilment' => $method, 'fit_type' => $g['fit_type'], 'pattern_id' => $g['pattern_id'], 'line_note' => $note, 'cloth_metres' => $g['cloth'] > 0 ? round($g['cloth'] / $g['qty'], 3) : null]);
                Database::execute('UPDATE measurement_records SET so_id = ?, so_line_id = ?, version = version + 1 WHERE id IN (' . Database::placeholders($g['ids']) . ')', array_merge([$soId, $lid], $g['ids']));
                $i++;
            }
            SalesOrderService::recalcTotals($soId);
            Audit::log($request, 'so_created_from_measurements', 'sales_orders', $soId, null, ['so_no' => $soNo, 'records' => count($recs)]);
            return [['id' => $soId, 'so_no' => $soNo, 'records' => count($recs), 'lines' => count($groups)], "Draft order $soNo made from " . count($recs) . ' measurements — check the prices and confirm it', 201];
        }, true);
    }

    /** After an order's lines are written again (an edit), point each record and PO line at the line of its size again. */
    public static function relink(int $soId): void
    {
        Database::execute('UPDATE measurement_records m JOIN sales_order_lines sl ON sl.so_id = m.so_id AND sl.variant_id = m.final_variant_id AND sl.fit_type = m.fit_type AND sl.pattern_id <=> m.pattern_id AND (sl.cloth_metres IS NULL) = (m.cloth_metres IS NULL)
              SET m.so_line_id = sl.id WHERE m.so_id = ?', [$soId]);
        Database::execute('UPDATE purchase_order_lines pol JOIN sales_order_lines sl ON sl.so_id = pol.so_id AND sl.variant_id = pol.variant_id
              SET pol.so_line_id = sl.id WHERE pol.so_id = ?', [$soId]);
    }

    /** The people, sizes and measurements on an order's lines, for the job sheet and the job card. */
    public static function forOrder(int $soId, ?array $lineIds = null): array
    {
        $params = [$soId];
        $where = 'm.so_id = ? AND m.status IN (\'approved\',\'superseded\')';
        if ($lineIds !== null) {
            if (!$lineIds) return [];
            $where .= ' AND m.so_line_id IN (' . Database::placeholders($lineIds) . ')';
            $params = array_merge($params, $lineIds);
        }
        $rows = self::castRows(Database::fetchAll('SELECT ' . self::LIST_COLS . ", m.measurements, m.so_line_id FROM measurement_records m JOIN students st ON st.id = m.customer_id JOIN items i ON i.id = m.item_id
            LEFT JOIN schools sc ON sc.id = m.school_id LEFT JOIN parties cp ON cp.id = m.party_id LEFT JOIN patterns p ON p.id = m.pattern_id
            LEFT JOIN item_variants tv ON tv.id = m.trial_variant_id LEFT JOIN item_variants fv ON fv.id = m.final_variant_id LEFT JOIN sales_orders so ON so.id = m.so_id
            WHERE $where ORDER BY i.name, fv.sort_order, m.fit_type, m.class_name, st.name", $params));
        $labels = [];
        foreach ($rows as &$r) {
            $r['measurements'] = self::decode($r['measurements']);
            $r['so_line_id'] = $r['so_line_id'] !== null ? (int)$r['so_line_id'] : null;
            $labels[$r['item_id']] ??= array_column(self::fieldsFor((int)$r['item_id']), 'label', 'code');
            $r['measurement_text'] = implode(', ', array_map(fn($k, $v) => ($labels[$r['item_id']][$k] ?? $k) . ' ' . rtrim(rtrim(number_format((float)$v, 2, '.', ''), '0'), '.'), array_keys($r['measurements']), $r['measurements']));
        }
        return $rows;
    }

    // GET /sales-orders/{id}/measurements — the job sheet: each line's people, sizes, measurements and instructions.
    public function jobSheet(Request $request): void
    {
        $id = (int)$request->param('id');
        $so = Database::fetch('SELECT so.id, so.so_no, so.order_date, so.required_date, so.status, so.fulfil_location_id, p.name AS party_name, sc.name AS school_name, st.name AS person_name, st.phone AS person_phone
              FROM sales_orders so JOIN parties p ON p.id = so.party_id LEFT JOIN schools sc ON sc.id = so.school_id LEFT JOIN students st ON st.id = so.student_id WHERE so.id = ?', [$id]);
        if (!$so) throw AppException::notFound('Sales order');
        Scope::assert($request, (int)$so['fulfil_location_id']);
        $lines = Cast::rows(Database::fetchAll('SELECT sl.id, sl.variant_id, sl.qty, sl.fulfilment, sl.fit_type, sl.line_note, i.name AS item_name, v.size, p.name AS pattern_name
              FROM sales_order_lines sl JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id LEFT JOIN patterns p ON p.id = sl.pattern_id WHERE sl.so_id = ? ORDER BY sl.id', [$id]), ['qty'], [], ['id', 'variant_id']);
        $people = self::forOrder($id);
        foreach ($lines as &$l) $l['people'] = array_values(array_filter($people, fn($r) => $r['so_line_id'] === $l['id']));
        $so['job_cards'] = Database::fetchAll("SELECT w.wo_no, w.status, w.current_stage, l.name AS unit_name, s.name AS assigned_name, w.department, w.due_date
              FROM work_orders w JOIN locations l ON l.id = w.unit_location_id LEFT JOIN staff s ON s.id = w.assigned_staff_id WHERE w.sales_order_id = ? AND w.status <> 'cancelled' ORDER BY w.id", [$id]);
        Response::success($so + ['lines' => $lines]);
    }

    // ── Whole-class measurements, not measured yet, student packing list ───────────────────────

    /** @return array{0:string,1:string} [normalised class, upper-case section] */
    private static function studentClassSection(array $student): array
    {
        [$cls, $secFromClass] = ClassLabels::split($student['class_name'] ?? null);
        $sec = strtoupper(trim((string)($student['section'] ?? '')));
        if ($sec === '' && $secFromClass !== null) $sec = $secFromClass;
        return [$cls, $sec];
    }

    /** Active garment definition for a school with sizes, patterns and measurement fields. */
    private static function schoolGarmentDetail(int $schoolId, int $itemId): ?array
    {
        $i = Database::fetch("SELECT id, name, sku, category, wearer, class_range FROM items WHERE id = ? AND item_type = 'garment' AND is_active = 1", [$itemId]);
        if (!$i) return null;
        $patterns = Database::fetchAll('SELECT id, name, code FROM patterns WHERE item_id = ? AND is_active = 1 AND (school_id <=> ? OR school_id IS NULL) ORDER BY school_id IS NULL, priority, id', [$itemId, $schoolId]);
        foreach ($patterns as &$pattern) {
            $groups = Database::fetchAll('SELECT pg.classes, pg.gender, gs.variant_id FROM pattern_groups pg LEFT JOIN pattern_group_sizes gs ON gs.group_id = pg.id WHERE pg.pattern_id = ?', [$pattern['id']]);
            $suggested = [];
            foreach ($groups as $group) {
                if ($group['variant_id'] !== null) $suggested[] = (int)$group['variant_id'];
            }
            if (!$groups) $suggested = array_map('intval', Database::fetchColumn('SELECT variant_id FROM pattern_sizes WHERE pattern_id = ?', [$pattern['id']]));
            $pattern['suggested_size_ids'] = array_values(array_unique($suggested));
        }
        unset($pattern);
        return [
            'item_id' => $itemId, 'name' => $i['name'], 'sku' => $i['sku'], 'category' => $i['category'],
            'wearer' => $i['wearer'], 'class_range' => $i['class_range'],
            'sizes' => Cast::rows(Database::fetchAll('SELECT id, size FROM item_variants WHERE item_id = ? AND is_active = 1 ORDER BY sort_order, id', [$itemId]), [], [], ['id']),
            'patterns' => Cast::rows($patterns, [], [], ['id']),
            'fields' => self::fieldsFor($itemId),
        ];
    }

    /** Normalise boy/girl/male/female filter query values to students.gender. */
    private static function genderFilter(string $raw): ?string
    {
        return match (strtolower(trim($raw))) {
            'male', 'boy', 'boys' => 'male',
            'female', 'girl', 'girls' => 'female',
            'other' => 'other',
            default => null,
        };
    }

    /** Expected garments for a school & season (school_items + items.school_id fallback). */
    private static function schoolUniformGarments(int $schoolId, string $season): array
    {
        $garments = [];
        $seen = [];
        foreach (ProductionPlans::schoolUniformForSeason($schoolId, $season) as $u) {
            if (($u['item_type'] ?? '') !== 'garment') continue;
            $iid = (int)$u['item_id'];
            $seen[$iid] = true;
            $garments[] = [
                'item_id' => $iid,
                'item_name' => (string)$u['item_name'],
                'classes' => array_values(array_map('strval', $u['classes'] ?? [])),
                'gender' => (string)($u['gender'] ?? 'both'),
            ];
        }
        $direct = Database::fetchAll("SELECT id, name, wearer, class_range FROM items WHERE school_id = ? AND item_type = 'garment' AND is_active = 1 ORDER BY name", [$schoolId]);
        foreach ($direct as $it) {
            $iid = (int)$it['id'];
            if (isset($seen[$iid])) continue;
            $seen[$iid] = true;
            $classes = trim((string)($it['class_range'] ?? '')) !== '' ? ClassLabels::expand((string)$it['class_range']) : [];
            $garments[] = [
                'item_id' => $iid,
                'item_name' => (string)$it['name'],
                'classes' => $classes,
                'gender' => ProductionPlans::wearerGender($it['wearer'] ?? null) ?? 'both',
            ];
        }
        usort($garments, fn($a, $b) => strcmp($a['item_name'], $b['item_name']));
        return $garments;
    }

    /**
     * GET /measurements/class?school_id=&class=&section=&gender=&item_id=&season=
     * Returns the school's classes, sections and garments, and when item_id is chosen,
     * the matching students pre-loaded with their latest measurement for that garment.
     */
    public function classSheet(Request $request): void
    {
        $schoolId = (int)$request->query('school_id', 0);
        if ($schoolId <= 0) {
            Response::success(['school' => null, 'season' => '', 'classes' => [], 'sections' => [], 'garments' => [], 'garment' => null, 'students' => []]);
        }
        $school = Database::fetch('SELECT id, name, season FROM schools WHERE id = ?', [$schoolId]);
        if (!$school) throw AppException::notFound('School');
        $season = trim((string)$request->query('season', '')) ?: (string)($school['season'] ?? '');
        $classRaw = trim((string)$request->query('class', ''));
        $classFilter = $classRaw !== '' ? ClassLabels::split($classRaw)[0] : '';
        $sectionFilter = strtoupper(trim((string)$request->query('section', '')));
        $genderFilter = self::genderFilter((string)$request->query('gender', ''));
        $itemId = (int)$request->query('item_id', 0);

        $allStudents = Database::fetchAll(
            "SELECT id, student_code, admission_no, name, class_name, section, gender, phone
               FROM students WHERE kind = 'student' AND school_id = ? AND is_active = 1",
            [$schoolId]
        );
        $classSet = [];
        $sectionSet = [];
        foreach ($allStudents as &$st) {
            [$cls, $sec] = self::studentClassSection($st);
            $st['_class'] = $cls;
            $st['_section'] = $sec;
            if ($cls !== '') $classSet[$cls] = true;
            if ($sec !== '') $sectionSet[$sec] = true;
        }
        unset($st);
        $classes = ClassLabels::sort(array_keys($classSet));
        $sections = array_keys($sectionSet);
        sort($sections, SORT_STRING);

        $itemIds = SchoolHubController::schoolItemIds($schoolId);
        $garments = [];
        if ($itemIds) {
            $garments = Cast::rows(Database::fetchAll(
                "SELECT id AS item_id, name, sku, category, wearer FROM items
                  WHERE id IN (" . Database::placeholders($itemIds) . ") AND item_type = 'garment' AND is_active = 1
                  ORDER BY name",
                $itemIds
            ), [], [], ['item_id']);
        }

        $garment = null;
        $studentsOut = [];
        if ($itemId > 0) {
            if (!in_array($itemId, array_map('intval', $itemIds), true)) {
                throw AppException::validation(['item_id' => 'Choose a garment of this school']);
            }
            $garment = self::schoolGarmentDetail($schoolId, $itemId);
            if (!$garment) throw AppException::validation(['item_id' => 'Choose an active garment']);

            $picked = array_values(array_filter($allStudents, function ($st) use ($classFilter, $sectionFilter, $genderFilter) {
                if ($classFilter !== '' && $st['_class'] !== $classFilter) return false;
                if ($sectionFilter !== '' && $st['_section'] !== $sectionFilter) return false;
                if ($genderFilter !== null && (string)($st['gender'] ?? '') !== $genderFilter) return false;
                return true;
            }));
            usort($picked, fn($a, $b) => [ClassLabels::rank($a['_class']), $a['_class'], $a['_section'], (string)$a['name'], (int)$a['id']]
                <=> [ClassLabels::rank($b['_class']), $b['_class'], $b['_section'], (string)$b['name'], (int)$b['id']]);

            $lastByStudent = [];
            if ($picked) {
                $cids = array_map(fn($st) => (int)$st['id'], $picked);
                $recs = Database::fetchAll(
                    "SELECT m.id, m.record_no, m.customer_id, m.status, m.season, m.pattern_id, m.trial_variant_id, m.final_variant_id,
                            tv.size AS trial_size, fv.size AS final_size, m.fit_type, m.qty, m.cloth_metres,
                            m.measurements, m.instructions, m.measured_on, m.measured_by, m.so_id
                       FROM measurement_records m
                       LEFT JOIN item_variants tv ON tv.id = m.trial_variant_id
                       LEFT JOIN item_variants fv ON fv.id = m.final_variant_id
                      WHERE m.customer_id IN (" . Database::placeholders($cids) . ") AND m.item_id = ? AND m.status IN ('draft','approved')
                      ORDER BY (m.season <=> ?) DESC, (m.status = 'approved') DESC, m.measured_on DESC, m.id DESC",
                    array_merge($cids, [$itemId, $season !== '' ? $season : null])
                );
                foreach ($recs as $rec) {
                    $cid = (int)$rec['customer_id'];
                    if (isset($lastByStudent[$cid])) continue;
                    $rec = Cast::row($rec, ['qty', 'cloth_metres'], [], ['id', 'customer_id', 'pattern_id', 'trial_variant_id', 'final_variant_id', 'so_id']);
                    $rec['measurements'] = self::decode($rec['measurements']);
                    $lastByStudent[$cid] = $rec;
                }
            }
            foreach ($picked as $st) {
                $cid = (int)$st['id'];
                $studentsOut[] = [
                    'id' => $cid,
                    'student_code' => $st['student_code'],
                    'admission_no' => $st['admission_no'],
                    'name' => $st['name'],
                    'class_name' => $st['class_name'],
                    'class_label' => $st['_class'],
                    'section' => $st['_section'],
                    'gender' => $st['gender'],
                    'phone' => $st['phone'],
                    'pattern_id' => ClassLabels::patternFor($schoolId, $itemId, $st['class_name'], $st['gender']),
                    'last' => $lastByStudent[$cid] ?? null,
                ];
            }
        }

        Response::success([
            'school' => Cast::row($school, [], [], ['id']),
            'season' => $season,
            'classes' => $classes,
            'sections' => $sections,
            'garments' => $garments,
            'garment' => $garment,
            'students' => $studentsOut,
        ]);
    }

    /**
     * POST /measurements/class  (Idempotency-Key required)
     * Save measurements for many students of a class & garment at once using the same save rules
     * as POST /measurements. A wrong line is named and the good lines are kept.
     */
    public function storeClass(Request $request): void
    {
        $in = new Input($request->body());
        $schoolId = $in->int('school_id', true, 1, PHP_INT_MAX, 'School');
        $itemId = $in->int('item_id', true, 1, PHP_INT_MAX, 'Garment');
        $defaultPatternId = $in->int('pattern_id', false, 1);
        $season = $in->str('season', false, 20, 'Season');
        $on = $in->date('measured_on', false, 'Measured on') ?? date('Y-m-d');
        $by = $in->str('measured_by', false, 80, 'Measured by');
        $approve = $in->bool('approve');
        $rows = $in->rows('rows', true, 200, 'student row');
        $in->done();

        $school = Database::fetch('SELECT id, name, season FROM schools WHERE id = ?', [$schoolId]);
        if (!$school) throw AppException::notFound('School');
        $itemIds = array_map('intval', SchoolHubController::schoolItemIds($schoolId));
        if (!in_array($itemId, $itemIds, true)) throw AppException::validation(['item_id' => 'Choose a garment of this school']);
        $item = Database::fetch("SELECT id, name, item_type FROM items WHERE id = ?", [$itemId]);
        if (!$item || $item['item_type'] !== 'garment') throw AppException::validation(['item_id' => 'Choose a garment']);
        if ($defaultPatternId && (int)Database::value('SELECT item_id FROM patterns WHERE id = ?', [$defaultPatternId]) !== $itemId) {
            throw AppException::validation(['pattern_id' => 'The pattern makes another garment']);
        }

        Idempotency::run($request, 'measurements.class', function () use ($request, $school, $schoolId, $itemId, $defaultPatternId, $season, $on, $by, $approve, $rows) {
            $pdo = Database::getInstance();
            $saved = [];
            $failed = [];
            $allErrors = [];
            $seenCustomers = [];
            $effSeason = $season ?? ($school['season'] !== null && $school['season'] !== '' ? (string)$school['season'] : null);

            foreach ($rows as $i => $r) {
                $cid = is_array($r) ? (int)($r['customer_id'] ?? 0) : 0;
                $st = $cid > 0 ? Database::fetch('SELECT * FROM students WHERE id = ?', [$cid]) : null;
                $who = $st ? (string)$st['name'] : ('Row ' . ($i + 1));
                $sp = 'mc_row_' . $i;
                $spActive = false;
                try {
                    if (!is_array($r)) throw AppException::validation(['row' => 'Invalid row']);
                    if (!$st || $st['kind'] !== 'student' || (int)$st['school_id'] !== $schoolId) {
                        throw AppException::validation(['customer_id' => 'Student does not belong to this school']);
                    }
                    if (isset($seenCustomers[$cid])) {
                        throw AppException::validation(['customer_id' => 'Student appears more than once in this sheet']);
                    }
                    $li = new Input($r);
                    $g = self::readGarment($li, $itemId);
                    $li->done();
                    $g['pattern_id'] ??= $defaultPatternId ?? ClassLabels::patternFor($schoolId, $itemId, $st['class_name'], $st['gender']);
                    self::checkGarment($g, "rows.$i", $approve);

                    $pdo->exec("SAVEPOINT `$sp`");
                    $spActive = true;
                    $recordNo = Sequence::next('measurement');
                    $mid = Database::insert('measurement_records', [
                        'record_no' => $recordNo,
                        'customer_id' => $cid,
                        'school_id' => $schoolId,
                        'party_id' => $st['party_id'],
                        'class_name' => $st['class_name'],
                        'gender' => $st['gender'],
                        'season' => $effSeason,
                        'item_id' => $itemId,
                        'pattern_id' => $g['pattern_id'],
                        'trial_variant_id' => $g['trial_variant_id'],
                        'final_variant_id' => $g['final_variant_id'],
                        'fit_type' => $g['fit_type'],
                        'measurements' => $g['measurements'] ? json_encode($g['measurements']) : null,
                        'instructions' => $g['instructions'],
                        'qty' => $g['qty'],
                        'cloth_metres' => $g['cloth_metres'],
                        'measured_on' => $on,
                        'measured_by' => $by,
                        'created_by' => (int)$request->user['user_id'],
                    ]);
                    Audit::log($request, 'measurement_taken', 'measurement_records', $mid, null, ['customer_id' => $cid, 'item_id' => $itemId, 'fit' => $g['fit_type'], 'bulk_class' => true]);
                    if ($approve) self::approveRow($request, $mid);
                    $pdo->exec("RELEASE SAVEPOINT `$sp`");
                    $spActive = false;
                    $seenCustomers[$cid] = true;

                    $saved[] = [
                        'row_index' => $i,
                        'customer_id' => $cid,
                        'name' => $who,
                        'id' => $mid,
                        'record_no' => $recordNo,
                        'status' => $approve ? 'approved' : 'draft',
                    ];
                } catch (AppException $e) {
                    if ($spActive) {
                        $pdo->exec("ROLLBACK TO SAVEPOINT `$sp`");
                        $pdo->exec("RELEASE SAVEPOINT `$sp`");
                    }
                    $failed[] = [
                        'row_index' => $i,
                        'customer_id' => $cid,
                        'name' => $who,
                        'message' => $e->getMessage(),
                        'errors' => $e->errors ?? [],
                    ];
                    $allErrors["rows.$i"] = "$who: " . $e->getMessage();
                } catch (Throwable $e) {
                    if ($spActive) {
                        $pdo->exec("ROLLBACK TO SAVEPOINT `$sp`");
                        $pdo->exec("RELEASE SAVEPOINT `$sp`");
                    }
                    throw $e;
                }
            }

            if (!$saved && $failed) {
                throw AppException::validation($allErrors, 'No measurements were saved.');
            }
            $total = count($saved) + count($failed);
            $msg = 'Saved ' . count($saved) . ' of ' . $total . ' student' . ($total === 1 ? '' : 's') . ($approve ? ' (approved)' : ' (draft)');
            if ($failed) {
                $msg .= '. Fix: ' . implode('; ', array_map(fn($f) => $f['name'] . ' (' . $f['message'] . ')', $failed));
            }
            return [['saved' => $saved, 'failed' => $failed, 'saved_count' => count($saved), 'failed_count' => count($failed)], $msg, 201];
        }, true);
    }

    /**
     * GET /measurements/unmeasured?school_id=&season=&class=&section=&gender=&item_id=&search=&format=csv
     * Active students of the school & season missing a measurement for one of their applicable garments.
     */
    public function unmeasured(Request $request): void
    {
        $schoolId = (int)$request->query('school_id', 0);
        if ($schoolId <= 0) {
            Response::paginated([], ['total' => 0, 'page' => 1, 'per_page' => 50, 'total_pages' => 1], 200, [
                'summary' => ['total' => 0, 'students_count' => 0, 'classes' => [], 'sections' => [], 'garments' => [], 'season' => ''],
            ]);
        }
        $school = Database::fetch('SELECT id, name, season FROM schools WHERE id = ?', [$schoolId]);
        if (!$school) throw AppException::notFound('School');
        $season = trim((string)$request->query('season', '')) ?: (string)($school['season'] ?? '');
        $classRaw = trim((string)$request->query('class', ''));
        $classFilter = $classRaw !== '' ? ClassLabels::split($classRaw)[0] : '';
        $sectionFilter = strtoupper(trim((string)$request->query('section', '')));
        $genderFilter = self::genderFilter((string)$request->query('gender', ''));
        $itemFilter = (int)$request->query('item_id', 0);
        $search = mb_strtolower(trim((string)$request->query('search', '')));

        $uniform = self::schoolUniformGarments($schoolId, $season);
        $students = Database::fetchAll(
            "SELECT id, student_code, admission_no, name, class_name, section, gender, phone
               FROM students WHERE kind = 'student' AND school_id = ? AND is_active = 1",
            [$schoolId]
        );
        $mParams = [$schoolId];
        $mSql = "SELECT DISTINCT customer_id, item_id FROM measurement_records WHERE school_id = ? AND status IN ('draft','approved')";
        if ($season !== '') { $mSql .= ' AND season = ?'; $mParams[] = $season; }
        $measured = [];
        $measuredAny = [];
        foreach (Database::fetchAll($mSql, $mParams) as $mr) {
            $cid = (int)$mr['customer_id'];
            $measured[$cid . ':' . (int)$mr['item_id']] = true;
            $measuredAny[$cid] = true;
        }

        $classSet = [];
        $sectionSet = [];
        $missing = [];
        foreach ($students as $st) {
            [$cls, $sec] = self::studentClassSection($st);
            if ($cls !== '') $classSet[$cls] = true;
            if ($sec !== '') $sectionSet[$sec] = true;
            if ($classFilter !== '' && $cls !== $classFilter) continue;
            if ($sectionFilter !== '' && $sec !== $sectionFilter) continue;
            if ($genderFilter !== null && (string)($st['gender'] ?? '') !== $genderFilter) continue;
            if ($search !== '') {
                $hay = mb_strtolower(implode(' ', [$st['name'], $st['student_code'] ?? '', $st['admission_no'] ?? '', $st['phone'] ?? '']));
                if (!str_contains($hay, $search)) continue;
            }
            $cid = (int)$st['id'];
            $stuGender = $st['gender'] === 'male' ? 'boys' : ($st['gender'] === 'female' ? 'girls' : null);

            if (!$uniform) {
                if (!isset($measuredAny[$cid]) && !$itemFilter) {
                    $missing[] = [
                        'id' => $cid . ':0',
                        'customer_id' => $cid,
                        'student_code' => $st['student_code'],
                        'person_name' => $st['name'],
                        'class_name' => $cls !== '' ? $cls : (string)($st['class_name'] ?? ''),
                        'section' => $sec,
                        'gender' => $st['gender'],
                        'phone' => $st['phone'],
                        'item_id' => null,
                        'item_name' => 'No garment set up',
                        'season' => $season,
                    ];
                }
                continue;
            }

            foreach ($uniform as $g) {
                if ($itemFilter && $g['item_id'] !== $itemFilter) continue;
                if ($g['classes'] && $cls !== '' && !in_array($cls, $g['classes'], true)) continue;
                if ($g['gender'] !== 'both' && $stuGender !== null && $g['gender'] !== $stuGender) continue;
                if (isset($measured[$cid . ':' . $g['item_id']])) continue;
                $missing[] = [
                    'id' => $cid . ':' . $g['item_id'],
                    'customer_id' => $cid,
                    'student_code' => $st['student_code'],
                    'person_name' => $st['name'],
                    'class_name' => $cls !== '' ? $cls : (string)($st['class_name'] ?? ''),
                    'section' => $sec,
                    'gender' => $st['gender'],
                    'phone' => $st['phone'],
                    'item_id' => $g['item_id'],
                    'item_name' => $g['item_name'],
                    'season' => $season,
                ];
            }
        }

        usort($missing, fn($a, $b) => [ClassLabels::rank(ClassLabels::split($a['class_name'])[0]), $a['class_name'], $a['section'], (string)$a['person_name'], (string)$a['item_name']]
            <=> [ClassLabels::rank(ClassLabels::split($b['class_name'])[0]), $b['class_name'], $b['section'], (string)$b['person_name'], (string)$b['item_name']]);

        $studentsCount = count(array_unique(array_column($missing, 'customer_id')));
        $classes = ClassLabels::sort(array_keys($classSet));
        $sections = array_keys($sectionSet);
        sort($sections, SORT_STRING);

        if ((string)$request->query('format', '') === 'csv') {
            Permission::assert($request, 'customers.export'); // students with their phone numbers, as on the Customers list
            $csvRows = array_map(fn($r) => [
                $r['person_name'], $r['student_code'], $r['class_name'], $r['section'],
                $r['gender'] === 'male' ? 'Boy' : ($r['gender'] === 'female' ? 'Girl' : ''),
                $r['phone'], $r['item_name'], $r['season'],
            ], $missing);
            $safeName = preg_replace('/[^A-Za-z0-9_-]+/', '-', (string)$school['name']) ?: ('school-' . $schoolId);
            self::streamCsv("not-measured-{$safeName}.csv", ['Student', 'Student ID', 'Class', 'Section', 'Gender', 'Phone', 'Garment', 'Season'], $csvRows);
        }

        $page = max(1, (int)$request->query('page', 1));
        $perPage = max(1, min(200, (int)$request->query('per_page', 50)));
        $total = count($missing);
        $slice = array_slice($missing, ($page - 1) * $perPage, $perPage);
        Response::paginated($slice, ['total' => $total, 'page' => $page, 'per_page' => $perPage, 'total_pages' => max(1, (int)ceil($total / $perPage))], 200, [
            'summary' => [
                'total' => $total,
                'students_count' => $studentsCount,
                'classes' => $classes,
                'sections' => $sections,
                'garments' => array_map(fn($g) => ['item_id' => $g['item_id'], 'item_name' => $g['item_name']], $uniform),
                'season' => $season,
            ],
        ]);
    }

    /** GET /sales-orders/{id}/packing-list[?format=csv] */
    public function packingListForOrder(Request $request): void
    {
        $id = (int)$request->param('id');
        $so = Database::fetch(
            'SELECT so.id, so.so_no, so.order_date, so.required_date, so.status, so.fulfil_location_id, p.name AS party_name, sc.name AS school_name
               FROM sales_orders so JOIN parties p ON p.id = so.party_id LEFT JOIN schools sc ON sc.id = so.school_id WHERE so.id = ?',
            [$id]
        );
        if (!$so) throw AppException::notFound('Sales order');
        Scope::assert($request, (int)$so['fulfil_location_id']);
        $data = self::buildPackingList($so, null, null, []);
        if ((string)$request->query('format', '') === 'csv') {
            self::exportPackingCsv("packing-list-{$so['so_no']}.csv", $data['rows']);
        }
        Response::success($data);
    }

    /** GET /dispatches/{id}/packing-list[?format=csv] */
    public function packingListForDispatch(Request $request): void
    {
        $id = (int)$request->param('id');
        $d = Database::fetch(
            'SELECT d.id, d.dispatch_no, d.dispatch_date, d.status, d.location_id, d.so_id, l.name AS location_name,
                    so.so_no, so.order_date, so.required_date, so.status AS so_status, p.name AS party_name, sc.name AS school_name
               FROM dispatches d JOIN sales_orders so ON so.id = d.so_id JOIN parties p ON p.id = so.party_id
               JOIN locations l ON l.id = d.location_id LEFT JOIN schools sc ON sc.id = so.school_id
              WHERE d.id = ?',
            [$id]
        );
        if (!$d) throw AppException::notFound('Dispatch');
        Scope::assert($request, (int)$d['location_id']);
        $dLines = Database::fetchAll(
            'SELECT dl.so_line_id, dl.qty, sl.qty AS so_qty, i.name AS item_name, v.size
               FROM dispatch_lines dl JOIN sales_order_lines sl ON sl.id = dl.so_line_id
               JOIN item_variants v ON v.id = dl.variant_id JOIN items i ON i.id = v.item_id
              WHERE dl.dispatch_id = ?',
            [$id]
        );
        $soLineIds = array_values(array_unique(array_map(fn($x) => (int)$x['so_line_id'], $dLines)));
        $partial = [];
        foreach ($dLines as $dl) {
            if ((float)$dl['qty'] < (float)$dl['so_qty'] - 0.0005) {
                $partial[] = [
                    'item_name' => $dl['item_name'],
                    'size' => $dl['size'],
                    'dispatched_qty' => round((float)$dl['qty'], 3),
                    'ordered_qty' => round((float)$dl['so_qty'], 3),
                ];
            }
        }
        $so = [
            'id' => (int)$d['so_id'], 'so_no' => $d['so_no'], 'order_date' => $d['order_date'],
            'required_date' => $d['required_date'], 'status' => $d['so_status'],
            'party_name' => $d['party_name'], 'school_name' => $d['school_name'],
        ];
        $dispatch = [
            'id' => (int)$d['id'], 'dispatch_no' => $d['dispatch_no'], 'dispatch_date' => $d['dispatch_date'],
            'status' => $d['status'], 'location_name' => $d['location_name'],
        ];
        $data = self::buildPackingList($so, $soLineIds, $dispatch, $partial);
        if ((string)$request->query('format', '') === 'csv') {
            self::exportPackingCsv("packing-list-{$d['dispatch_no']}.csv", $data['rows']);
        }
        Response::success($data);
    }

    private static function buildPackingList(array $so, ?array $lineIds, ?array $dispatch, array $partialLines): array
    {
        $recs = self::forOrder((int)$so['id'], $lineIds);
        $studentIds = [];
        if ($recs) {
            $cids = array_values(array_unique(array_map(fn($r) => (int)$r['customer_id'], $recs)));
            foreach (Database::fetchAll('SELECT id, admission_no, dhobi_no, section FROM students WHERE id IN (' . Database::placeholders($cids) . ')', $cids) as $s) {
                $studentIds[(int)$s['id']] = $s;
            }
        }
        $rows = [];
        foreach ($recs as $r) {
            $cid = (int)$r['customer_id'];
            $meta = $studentIds[$cid] ?? ['admission_no' => null, 'dhobi_no' => null, 'section' => null];
            [$cls, $sec] = self::studentClassSection(['class_name' => $r['class_name'], 'section' => $meta['section']]);
            $classLabel = $cls !== '' ? ($sec !== '' ? "$cls $sec" : $cls) : 'No class';
            $rows[] = [
                'record_id' => (int)$r['id'],
                'record_no' => $r['record_no'],
                'customer_id' => $cid,
                'student_name' => $r['person_name'],
                'student_code' => $r['student_code'],
                'admission_no' => $meta['admission_no'],
                'dhobi_no' => $meta['dhobi_no'],
                'class_name' => $classLabel,
                'class_label' => $cls,
                'section' => $sec,
                'gender' => $r['gender'],
                'item_name' => $r['item_name'],
                'pattern_name' => $r['pattern_name'],
                'size' => $r['final_size'],
                'fit_type' => $r['fit_type'],
                'measurement_text' => $r['measurement_text'],
                'qty' => (float)$r['qty'],
                'instructions' => $r['instructions'],
            ];
        }
        usort($rows, fn($a, $b) => [ClassLabels::rank($a['class_label']), $a['class_name'], (string)$a['student_name'], $a['customer_id'], (string)$a['item_name'], (string)$a['size']]
            <=> [ClassLabels::rank($b['class_label']), $b['class_name'], (string)$b['student_name'], $b['customer_id'], (string)$b['item_name'], (string)$b['size']]);

        $groupsMap = [];
        foreach ($rows as $row) {
            $key = $row['class_name'];
            if (!isset($groupsMap[$key])) {
                $groupsMap[$key] = ['class_name' => $key, 'student_ids' => [], 'total_qty' => 0.0, 'rows' => []];
            }
            $groupsMap[$key]['student_ids'][$row['customer_id']] = true;
            $groupsMap[$key]['total_qty'] = round($groupsMap[$key]['total_qty'] + $row['qty'], 3);
            $groupsMap[$key]['rows'][] = $row;
        }
        $groups = array_values(array_map(fn($g) => [
            'class_name' => $g['class_name'],
            'student_count' => count($g['student_ids']),
            'total_qty' => $g['total_qty'],
            'rows' => $g['rows'],
        ], $groupsMap));

        return [
            'business' => InvoicePrintController::business(),
            'order' => Cast::row($so, [], [], ['id']),
            'dispatch' => $dispatch,
            'partial_lines' => $partialLines,
            'groups' => $groups,
            'rows' => $rows,
            'totals' => [
                'students' => count(array_unique(array_column($rows, 'customer_id'))),
                'pieces' => round(array_sum(array_column($rows, 'qty')), 3),
            ],
        ];
    }

    private static function exportPackingCsv(string $filename, array $rows): never
    {
        $csvRows = array_map(fn($r) => [
            $r['class_name'], $r['student_name'], $r['student_code'], $r['item_name'], $r['pattern_name'],
            $r['size'], $r['fit_type'], $r['measurement_text'], $r['qty'], $r['instructions'], '',
        ], $rows);
        self::streamCsv($filename, ['Class', 'Student', 'Student ID', 'Garment', 'Pattern', 'Size', 'Fit', 'Measurements', 'Qty', 'Instructions', 'Packed'], $csvRows);
    }

    private static function streamCsv(string $filename, array $headers, array $rows): never
    {
        $safe = static function (mixed $v): string {
            if ($v === null) return '';
            $s = (string)$v;
            if ($s !== '' && in_array($s[0], ['=', '+', '@', "\t", "\r"], true)) {
                return "'" . $s;
            }
            return $s;
        };
        $fp = fopen('php://temp', 'r+');
        fputcsv($fp, array_map($safe, $headers));
        foreach ($rows as $row) fputcsv($fp, array_map($safe, $row));
        rewind($fp);
        $body = (string)stream_get_contents($fp);
        fclose($fp);
        header('Content-Type: text/csv; charset=UTF-8');
        header('Content-Disposition: attachment; filename="' . preg_replace('/[^A-Za-z0-9._-]+/', '-', $filename) . '"');
        header('Cache-Control: no-store');
        echo "\xEF\xBB\xBF" . $body;
        exit;
    }
}
