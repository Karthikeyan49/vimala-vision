<?php
declare(strict_types=1);

/**
 * MD-02 Schools & Sizes — the school, its season, the uniforms it allows and
 * its own size chart. Checks (blueprint MD-02):
 *   • the same size label may measure differently at different schools — a
 *     chart row belongs to (school, item, size) with its effective date
 *   • historic seasons stay unchanged on past orders — a chart change is a new
 *     row from a new date; the old one is retired, never edited away
 *   • the school's billing contact is a shared party (MD-03)
 */
class SchoolController
{
    private const SORTABLE = ['name' => 's.name', 'code' => 's.code', 'season' => 's.season', 'updated' => 's.updated_at'];

    // GET /schools?status=&search=
    public function index(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (s.name LIKE ? OR s.code LIKE ? OR s.phone LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        $status = (string)$request->query('status', '');
        if ($status === 'active') $where .= ' AND s.is_active = 1';
        if ($status === 'inactive') $where .= ' AND s.is_active = 0';
        if ($g = (int)$request->query('group_id', 0)) { $where .= ' AND s.group_id = ?'; $params[] = $g; }
        [$rows, $pg] = ListQuery::run($request,
            "s.*, p.name AS party_name, sg.name AS group_name,
             (SELECT COUNT(*) FROM school_items si WHERE si.school_id = s.id AND si.is_active = 1) AS linked_styles,
             (SELECT GROUP_CONCAT(DISTINCT si.class_range SEPARATOR ', ') FROM school_items si WHERE si.school_id = s.id AND si.is_active = 1) AS class_groups,
             (SELECT COUNT(*) FROM size_charts sc WHERE sc.school_id = s.id AND sc.is_active = 1) AS size_rows",
            'FROM schools s LEFT JOIN parties p ON p.id = s.party_id LEFT JOIN school_groups sg ON sg.id = s.group_id' . $where, $params, self::SORTABLE, 'name');
        Response::paginated(Cast::rows($rows, [], ['is_active'], ['linked_styles', 'size_rows', 'party_id', 'group_id']), $pg);
    }

    // GET /schools/{id}
    public function show(Request $request): void
    {
        $id = (int)$request->param('id');
        $s = Database::fetch('SELECT s.*, p.name AS party_name, sg.name AS group_name FROM schools s LEFT JOIN parties p ON p.id = s.party_id
                                LEFT JOIN school_groups sg ON sg.id = s.group_id WHERE s.id = ?', [$id]);
        if (!$s) throw AppException::notFound('School');
        Response::success([
            'school' => Cast::row($s, [], ['is_active'], ['party_id', 'group_id', 'version']),
            'items'  => $this->schoolItems($id),
            'sizes'  => $this->charts($id, null, true),
            'orders' => Cast::rows(Database::fetchAll(
                'SELECT id, so_no, order_date, status, total FROM sales_orders WHERE school_id = ? ORDER BY id DESC LIMIT 20', [$id]
            ), ['total']),
        ]);
    }

    // POST /schools
    public function store(Request $request): void
    {
        $data = $this->read($request);
        $row = Database::transaction(function () use ($request, $data) {
            if ($data['code'] === null) $data['code'] = Sequence::nextUnique('school', 'schools', 'code');
            else Sequence::claimManual('school', $data['code']);
            if (Database::value('SELECT 1 FROM schools WHERE code = ?', [$data['code']])) throw AppException::conflict('School code ' . $data['code'] . ' is already used.');
            $id = Database::insert('schools', $data);
            // A school is also a customer party (Sales → Customers) so it can be billed; link one when none was chosen.
            if (!$data['party_id']) {
                $pid = Database::insert('parties', [
                    'code' => Sequence::nextUnique('party', 'parties', 'code'), 'name' => $data['name'], 'is_customer' => 1, 'is_school' => 1,
                    'mobile' => $data['phone'], 'address' => $data['address'], 'contact_person' => $data['contact_person'],
                ]);
                Database::update('schools', ['party_id' => $pid], ['id' => $id]);
            }
            Audit::log($request, 'school_created', 'schools', $id, null, $data);
            return Database::fetch('SELECT * FROM schools WHERE id = ?', [$id]);
        });
        Response::success(Cast::row($row, [], ['is_active']), 'School created', 201);
    }

    // PUT /schools/{id}
    public function update(Request $request): void
    {
        $id = (int)$request->param('id');
        $data = $this->read($request);
        $loaded = EditVersion::from($request->body());
        $row = Database::transaction(function () use ($request, $id, $data, $loaded) {
            $row = Database::fetch('SELECT * FROM schools WHERE id = ? FOR UPDATE', [$id]);
            if (!$row) throw AppException::notFound('School');
            EditVersion::assert($row, $loaded, 'School ' . $row['name']);
            $data['code'] ??= $row['code'];
            $data['party_id'] ??= $row['party_id'] !== null ? (int)$row['party_id'] : null;
            if (Database::value('SELECT 1 FROM schools WHERE code = ? AND id <> ?', [$data['code'], $id])) throw AppException::conflict('School code ' . $data['code'] . ' is already used.');
            [$old, $new] = Audit::diff($row, $data);
            if ($new) {
                EditVersion::update('schools', $data, $id, (int)$row['version'], 'School ' . $row['name']);
                Audit::log($request, 'school_updated', 'schools', $id, $old, $new);
            }
            return Database::fetch('SELECT * FROM schools WHERE id = ?', [$id]);
        });
        Response::success(Cast::row($row, [], ['is_active']), 'School saved');
    }

    // GET /school-items?school_id=&item_id=&search=&history=1  — history=1 also lists the uniforms that were taken off the school's list
    public function items(Request $request): void
    {
        $sid = (int)$request->query('school_id', 0);
        Response::success($this->schoolItems($sid ?: null, (int)$request->query('item_id', 0) ?: null, trim((string)$request->query('search', '')), (string)$request->query('history', '') === '1'));
    }

    // POST /school-items  { school_id, item_id, classes?, class_range?, gender?, gender_fit?, sets_per_student?, season? }
    public function linkItem(Request $request): void
    {
        $in = new Input($request->body());
        $schoolId = $in->int('school_id', true, 1, PHP_INT_MAX, 'School');
        $itemId = $in->int('item_id', true, 1, PHP_INT_MAX, 'Uniform item');
        $classesRaw = $in->raw('classes');
        $classRange = $in->str('class_range', false, 40);
        $hasGender = $in->has('gender') && $in->raw('gender') !== null && $in->raw('gender') !== '';
        $genderIn = $in->enum('gender', ['boys', 'girls', 'both'], false, null, 'Worn by');
        $genderFit = $in->str('gender_fit', false, 30);
        $sets = $in->num('sets_per_student', false, 0, 20, 'Sets per student') ?? 1.0;
        $season = $in->str('season', false, 20);
        $buyPct = $in->num('buy_pct', false, 0, 100, 'Students out of 100 who buy it') ?? 100.0;
        $lastSeason = self::lastSeason($in);
        $in->done();
        if ($season !== null && $season !== '') $season = ProductionPlans::normaliseSeason($season);
        if ($season !== null && preg_match('/\d/', $season) && ProductionPlans::seasonRange($season) === null) {
            throw AppException::validation(['season' => 'Write the season as years, like 2026-27']);
        }
        $row = Database::transaction(function () use ($request, $schoolId, $itemId, $classesRaw, $classRange, $hasGender, $genderIn, $genderFit, $sets, $season, $buyPct, $lastSeason) {
            $school = Database::fetch('SELECT id, season FROM schools WHERE id = ?', [$schoolId]);
            if (!$school) throw AppException::notFound('School');
            $item = Database::fetch('SELECT id, name, wearer FROM items WHERE id = ?', [$itemId]);
            if (!$item) throw AppException::notFound('Item');

            $classes = self::normaliseClassesInput($classesRaw, $classRange);
            $gender = $hasGender
                ? (string)$genderIn
                : self::parseGender(null, $genderFit, $item['wearer'] ?? null);
            $wearerForced = ProductionPlans::wearerGender($item['wearer'] ?? null);
            if ($wearerForced !== null && $gender !== $wearerForced) {
                $msg = $wearerForced === 'boys'
                    ? $item['name'] . " is a boys' garment, so this uniform line is for boys only."
                    : $item['name'] . " is a girls' garment, so this uniform line is for girls only.";
                throw AppException::validation(['gender' => $msg]);
            }
            $data = [
                'school_id'        => $schoolId,
                'item_id'          => $itemId,
                'classes'          => $classes ? implode(',', $classes) : null,
                'class_range'      => $classRange !== null && trim($classRange) !== '' ? trim($classRange) : ($classes ? mb_substr(ClassLabels::text($classes), 0, 40) : null),
                'gender'           => $gender,
                'gender_fit'       => $genderFit !== null && trim($genderFit) !== '' ? trim($genderFit) : ($gender === 'boys' ? 'Boys' : ($gender === 'girls' ? 'Girls' : 'Boys & girls')),
                'sets_per_student' => round((float)$sets, 2),
                'buy_pct'          => $buyPct,
                'last_season'      => $lastSeason,
                'season'           => $season,
                'is_active'        => 1,
            ];
            $existing = Database::fetch('SELECT id, is_active FROM school_items WHERE school_id = ? AND item_id = ? AND season <=> ? LIMIT 1', [$schoolId, $itemId, $season]);
            if ($existing) {
                if ((int)$existing['is_active'] === 1) {
                    throw AppException::conflict('This uniform is already linked to the school for the season.');
                }
                Database::update('school_items', $data, ['id' => (int)$existing['id']]);
                Audit::log($request, 'school_item_linked', 'school_items', (int)$existing['id'], null, $data);
                return (int)$existing['id'];
            }
            $id = Database::insert('school_items', $data);
            Audit::log($request, 'school_item_linked', 'school_items', $id, null, $data);
            return $id;
        });
        Response::success(['id' => $row], 'Uniform linked', 201);
    }

    // PUT /school-items/{id}  { classes?, class_range?, gender?, gender_fit?, sets_per_student?, season? }
    public function updateItem(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $classesRaw = $in->raw('classes');
        $hasClasses = $in->has('classes') || $in->has('class_range');
        $classRange = $in->str('class_range', false, 40);
        $hasGender = $in->has('gender') && $in->raw('gender') !== null && $in->raw('gender') !== '';
        $genderIn = $in->enum('gender', ['boys', 'girls', 'both'], false, null, 'Worn by');
        $genderFit = $in->str('gender_fit', false, 30);
        $hasSets = $in->has('sets_per_student');
        $sets = $in->num('sets_per_student', false, 0, 20, 'Sets per student');
        $hasSeason = $in->has('season');
        $season = $in->str('season', false, 20);
        $buyPct = $in->num('buy_pct', false, 0, 100, 'Students out of 100 who buy it');
        $hasLast = $in->has('last_season');
        $lastSeason = self::lastSeason($in);
        $in->done();
        if ($season !== null && $season !== '') $season = ProductionPlans::normaliseSeason($season);
        if ($season !== null && preg_match('/\d/', $season) && ProductionPlans::seasonRange($season) === null) {
            throw AppException::validation(['season' => 'Write the season as years, like 2026-27']);
        }
        Database::transaction(function () use ($request, $id, $classesRaw, $hasClasses, $classRange, $hasGender, $genderIn, $genderFit, $hasSets, $sets, $hasSeason, $season, $buyPct, $hasLast, $lastSeason) {
            $old = Database::fetch('SELECT * FROM school_items WHERE id = ? FOR UPDATE', [$id]);
            if (!$old) throw AppException::notFound('Link');
            $item = Database::fetch('SELECT id, name, wearer FROM items WHERE id = ?', [(int)$old['item_id']]);
            if (!$item) throw AppException::notFound('Item');

            $update = [];
            if ($hasClasses) {
                $classes = self::normaliseClassesInput($classesRaw, $classRange);
                $update['classes'] = $classes ? implode(',', $classes) : null;
                $update['class_range'] = $classRange !== null && trim($classRange) !== '' ? trim($classRange) : ($classes ? mb_substr(ClassLabels::text($classes), 0, 40) : null);
            }
            if ($hasGender || $genderFit !== null) {
                $gender = $hasGender ? (string)$genderIn : self::parseGender($old['gender'] ?? null, $genderFit, $item['wearer'] ?? null);
                $wearerForced = ProductionPlans::wearerGender($item['wearer'] ?? null);
                if ($wearerForced !== null && $gender !== $wearerForced) {
                    $msg = $wearerForced === 'boys'
                        ? $item['name'] . " is a boys' garment, so this uniform line is for boys only."
                        : $item['name'] . " is a girls' garment, so this uniform line is for girls only.";
                    throw AppException::validation(['gender' => $msg]);
                }
                $update['gender'] = $gender;
                $update['gender_fit'] = $genderFit !== null && trim($genderFit) !== '' ? trim($genderFit) : ($gender === 'boys' ? 'Boys' : ($gender === 'girls' ? 'Girls' : 'Boys & girls'));
            }
            if ($hasSets && $sets !== null) $update['sets_per_student'] = round((float)$sets, 2);
            if ($buyPct !== null) $update['buy_pct'] = $buyPct;
            if ($hasLast) $update['last_season'] = $lastSeason;
            if ($hasSeason) {
                if (Database::value('SELECT 1 FROM school_items WHERE school_id = ? AND item_id = ? AND season <=> ? AND id <> ? AND is_active = 1', [(int)$old['school_id'], (int)$old['item_id'], $season, $id])) {
                    throw AppException::conflict('This uniform is already linked to the school for that season.');
                }
                $update['season'] = $season;
            }
            if ($update) {
                Database::update('school_items', $update, ['id' => $id]);
                Audit::log($request, 'school_item_updated', 'school_items', $id, $old, $update);
            }
        });
        Response::success(['id' => $id], 'Uniform saved');
    }

    /** The last season a uniform item is worn (the school changes its design after it); null = no end. */
    private static function lastSeason(Input $in): ?string
    {
        $s = $in->str('last_season', false, 20);
        if ($s === null || $s === '') return null;
        $s = (string)ProductionPlans::normaliseSeason($s);
        if (ProductionPlans::seasonRange($s) === null) throw AppException::validation(['last_season' => 'Write the season as years, like 2026-27']);
        return $s;
    }

    /** Parse stored school_items.classes, falling back to legacy class_range text via ClassLabels. @return string[] */
    public static function parseClasses(?string $classes, ?string $classRange): array
    {
        $raw = trim((string)$classes);
        if ($raw !== '') {
            return ClassLabels::sort(array_values(array_unique(array_filter(
                array_map(fn($c) => ClassLabels::normalise((string)$c), explode(',', $raw)),
                fn($c) => $c !== ''
            ))));
        }
        $cr = trim((string)$classRange);
        return $cr !== '' ? ClassLabels::expand($cr) : [];
    }

    /** Normalise API input for school_items classes (array or string), falling back to class_range. @return string[] */
    private static function normaliseClassesInput($classesRaw, ?string $classRange): array
    {
        if (is_array($classesRaw)) {
            $list = ClassLabels::sort(array_values(array_unique(array_filter(
                array_map(fn($c) => ClassLabels::normalise((string)$c), $classesRaw),
                fn($c) => $c !== ''
            ))));
            if ($list) return $list;
        } elseif (is_string($classesRaw) && trim($classesRaw) !== '') {
            $list = ClassLabels::expand($classesRaw);
            if ($list) return $list;
        }
        return $classRange !== null && trim($classRange) !== '' ? ClassLabels::expand($classRange) : [];
    }

    /** Resolve effective uniform line gender from stored gender, legacy gender_fit text, or item wearer. */
    public static function parseGender(?string $gender, ?string $genderFit, ?string $itemWearer): string
    {
        if (in_array($gender, ['boys', 'girls', 'both'], true)) return $gender;
        $gf = strtolower(trim((string)$genderFit));
        if ($gf !== '') {
            $hasGirl = str_contains($gf, 'girl') || str_contains($gf, 'female');
            $hasBoy = str_contains($gf, 'boy') || (str_contains($gf, 'male') && !$hasGirl);
            if ($hasBoy && !$hasGirl) return 'boys';
            if ($hasGirl && !$hasBoy) return 'girls';
            if (($hasBoy && $hasGirl) || str_contains($gf, 'both') || str_contains($gf, 'unisex')) return 'both';
        }
        return ProductionPlans::defaultGenderForWearer($itemWearer);
    }

    // DELETE /school-items/{id}  — unlinks for future orders; past orders keep their lines.
    public function unlinkItem(Request $request): void
    {
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            if (Database::execute('UPDATE school_items SET is_active = 0 WHERE id = ?', [$id]) === 0) throw AppException::notFound('Link');
            Audit::log($request, 'school_item_unlinked', 'school_items', $id);
        });
        Response::success(null, 'Unlinked');
    }

    // GET /size-charts?school_id=&party_id=&item_id=&pattern_id=&history=1
    public function sizeCharts(Request $request): void
    {
        $sid = (int)$request->query('school_id', 0);
        $item = (int)$request->query('item_id', 0);
        Response::success($this->charts($sid ?: null, $item ?: null, $request->query('history') !== '1', (int)$request->query('party_id', 0) ?: null, (int)$request->query('pattern_id', 0) ?: null));
    }

    /**
     * POST /size-charts { school_id? | party_id?, item_id, pattern_id?, gender? (boys|girls), size_label, measurements: {code: value},
     *   effective_from } — a chart row for a school or a corporate client, a garment, its pattern (the pattern's class
     * groups give the classes) and boys or girls. The measurements are the garment's own fields (measurement_fields);
     * chest / waist / length / sleeve are still read for an older caller.
     */
    public function addSize(Request $request): void
    {
        $in = new Input($request->body());
        $data = [
            'school_id'      => $in->int('school_id', false, 1),
            'party_id'       => $in->int('party_id', false, 1),
            'item_id'        => $in->int('item_id', true, 1, PHP_INT_MAX, 'Uniform item'),
            'pattern_id'     => $in->int('pattern_id', false, 1),
            'gender'         => $in->enum('gender', ['boys', 'girls'], false, null, 'Boys / girls'),
            'size_label'     => $in->str('size_label', true, 20, 'Size label'),
            'chest'          => $in->num('chest', false, 0, 200),
            'waist'          => $in->num('waist', false, 0, 200),
            'length'         => $in->num('length', false, 0, 200),
            'sleeve'         => $in->num('sleeve', false, 0, 200),
            'effective_from' => $in->date('effective_from', true, 'Effective from'),
        ];
        $values = MeasurementController::readValues($in, 'measurements', $data['item_id'] ?? 0);
        $in->done();
        foreach (['chest', 'waist', 'length', 'sleeve'] as $k) {
            if ($data[$k] !== null && !isset($values[$k])) $values[$k] = $data[$k];
            elseif ($data[$k] === null && isset($values[$k])) $data[$k] = $values[$k];
        }
        if (!$values) throw AppException::validation(['measurements' => 'Enter at least one measurement']);
        if ($data['school_id'] && $data['party_id']) throw AppException::validation(['party_id' => 'A chart is for a school or for a corporate client, not both']);
        if ($data['pattern_id']) {
            $pat = Database::fetch('SELECT item_id, school_id FROM patterns WHERE id = ?', [$data['pattern_id']]);
            if (!$pat || (int)$pat['item_id'] !== $data['item_id']) throw AppException::validation(['pattern_id' => 'The pattern makes another garment']);
            $data['school_id'] ??= $pat['school_id'] !== null ? (int)$pat['school_id'] : null;
        }
        $data['measurements'] = json_encode($values);
        $id = Database::transaction(function () use ($request, $data) {
            $key = 'school_id <=> ? AND party_id <=> ? AND item_id = ? AND pattern_id <=> ? AND gender <=> ? AND size_label = ?';
            $kp = [$data['school_id'], $data['party_id'], $data['item_id'], $data['pattern_id'], $data['gender'], $data['size_label']];
            // A new measurement for the same chart row supersedes the current one from its date.
            Database::execute("UPDATE size_charts SET is_active = 0 WHERE $key AND is_active = 1 AND effective_from < ?", array_merge($kp, [$data['effective_from']]));
            if (Database::value("SELECT 1 FROM size_charts WHERE $key AND effective_from = ? AND is_active = 1", array_merge($kp, [$data['effective_from']]))) {
                throw AppException::conflict('This size already has a measurement from that date.');
            }
            $id = Database::insert('size_charts', $data);
            Audit::log($request, 'size_chart_added', 'size_charts', $id, null, $data);
            return $id;
        });
        Response::success(['id' => $id], 'Size saved', 201);
    }

    // POST /size-charts/{id}/retire
    public function retireSize(Request $request): void
    {
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            if (Database::execute('UPDATE size_charts SET is_active = 0 WHERE id = ? AND is_active = 1', [$id]) === 0) throw AppException::notFound('Size row');
            Audit::log($request, 'size_chart_retired', 'size_charts', $id);
        });
        Response::success(null, 'Retired');
    }

    private function schoolItems(?int $schoolId, ?int $itemId = null, string $search = '', bool $history = false): array
    {
        $params = [];
        $where = $history ? 'WHERE 1 = 1' : 'WHERE si.is_active = 1';
        if ($schoolId) { $where .= ' AND si.school_id = ?'; $params[] = $schoolId; }
        if ($itemId) { $where .= ' AND si.item_id = ?'; $params[] = $itemId; }
        if ($search !== '') { $where .= ' AND (i.name LIKE ? OR i.sku LIKE ? OR sc.name LIKE ? OR si.class_range LIKE ? OR si.classes LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%", "%$search%", "%$search%"); }
        $rows = Cast::rows(Database::fetchAll(
            "SELECT si.id, si.school_id, si.is_active, sc.name AS school_name, si.item_id, i.sku, i.name AS item_name, i.item_type, i.wearer AS item_wearer,
                    si.class_range, si.classes, si.gender_fit, si.gender, si.sets_per_student, si.buy_pct, si.last_season, si.season,
                    (SELECT GROUP_CONCAT(v.size ORDER BY v.sort_order SEPARATOR ', ') FROM item_variants v WHERE v.item_id = i.id AND v.is_active = 1) AS sizes
               FROM school_items si JOIN items i ON i.id = si.item_id JOIN schools sc ON sc.id = si.school_id
              $where ORDER BY sc.name, i.name LIMIT 1000", $params
        ), ['sets_per_student', 'buy_pct'], ['is_active'], ['school_id', 'item_id']);
        foreach ($rows as &$r) {
            $cls = self::parseClasses($r['classes'] ?? null, $r['class_range'] ?? null);
            $r['classes'] = $cls;
            $r['classes_text'] = $cls ? ClassLabels::text($cls) : ($r['class_range'] ?? null);
            $r['gender'] = self::parseGender($r['gender'] ?? null, $r['gender_fit'] ?? null, $r['item_wearer'] ?? null);
            $r['sets_per_student'] = isset($r['sets_per_student']) && $r['sets_per_student'] !== null ? (float)$r['sets_per_student'] : 1.0;
            $r['season_label'] = $r['season'] !== null && trim((string)$r['season']) !== '' ? 'used from ' . $r['season'] : 'Always';
        }
        unset($r);
        return $rows;
    }

    private function charts(?int $schoolId, ?int $itemId, bool $activeOnly, ?int $partyId = null, ?int $patternId = null): array
    {
        $params = [];
        $where = 'WHERE 1 = 1';
        if ($schoolId) { $where .= ' AND c.school_id = ?'; $params[] = $schoolId; }
        if ($partyId) { $where .= ' AND c.party_id = ?'; $params[] = $partyId; }
        if ($itemId) { $where .= ' AND c.item_id = ?'; $params[] = $itemId; }
        if ($patternId) { $where .= ' AND c.pattern_id = ?'; $params[] = $patternId; }
        if ($activeOnly) $where .= ' AND c.is_active = 1';
        $rows = Cast::rows(Database::fetchAll(
            "SELECT c.*, sc.name AS school_name, cp.name AS client_name, i.name AS item_name, i.sku, i.category, p.name AS pattern_name
               FROM size_charts c JOIN items i ON i.id = c.item_id LEFT JOIN schools sc ON sc.id = c.school_id LEFT JOIN parties cp ON cp.id = c.party_id
               LEFT JOIN patterns p ON p.id = c.pattern_id
              $where ORDER BY sc.name, cp.name, i.name, p.name, c.gender, c.size_label, c.effective_from DESC LIMIT 2000", $params
        ), ['chest', 'waist', 'length', 'sleeve'], ['is_active'], ['school_id', 'party_id', 'item_id', 'pattern_id']);
        foreach ($rows as &$r) $r['measurements'] = MeasurementController::decode($r['measurements'] ?? null);
        return $rows;
    }

    private function read(Request $request): array
    {
        $in = new Input($request->body());
        $code = $in->str('code', false, 20, 'School code');
        $data = [
            'code'           => $code !== null ? strtoupper($code) : null,
            'name'           => $in->str('name', true, 160, 'School name'),
            'party_id'       => $in->int('party_id', false, 1),
            'group_id'       => $in->int('group_id', false, 1),
            'contact_person' => $in->str('contact_person', false, 120),
            'phone'          => $in->phone('phone', false),
            'address'        => $in->str('address', false, 255),
            'season'         => $in->str('season', true, 20, 'Season / year'),
            'is_active'      => $in->bool('is_active', true) ? 1 : 0,
        ];
        $in->done();
        // A season written as years must be a real one (2026-27): a slip like "2026-2" or "26-27" would silently drop the school out of every season view.
        // A plain word ("Annual") is still accepted — such a school simply has no season range.
        $data['season'] = (string)ProductionPlans::normaliseSeason((string)$data['season']);
        if (preg_match('/\d/', (string)$data['season']) && ProductionPlans::seasonRange((string)$data['season']) === null) {
            throw AppException::validation(['season' => 'Write the season as years, like 2026-27']);
        }
        if ($data['party_id'] && !Database::value('SELECT 1 FROM parties WHERE id = ?', [$data['party_id']])) {
            throw AppException::validation(['party_id' => 'Customer not found']);
        }
        if ($data['group_id'] && !Database::value('SELECT 1 FROM school_groups WHERE id = ?', [$data['group_id']])) {
            throw AppException::validation(['group_id' => 'School group not found']);
        }
        return $data;
    }

    // ── School groups (brief v2 I6, SET-03): one school, several branches — each branch a school record ──

    // GET /school-groups?status=active|all
    public function groups(Request $request): void
    {
        $where = (string)$request->query('status', 'active') === 'all' ? '' : ' WHERE g.is_active = 1';
        $rows = Database::fetchAll(
            "SELECT g.*, (SELECT COUNT(*) FROM schools s WHERE s.group_id = g.id) AS branch_count,
                    (SELECT GROUP_CONCAT(s.name ORDER BY s.name SEPARATOR ', ') FROM schools s WHERE s.group_id = g.id) AS branches
               FROM school_groups g$where ORDER BY g.name");
        Response::success(Cast::rows($rows, [], ['is_active'], ['branch_count', 'version']));
    }

    // POST /school-groups { code?, name, notes?, school_ids? }   PUT /school-groups/{id} (the same, with version)
    public function saveGroup(Request $request): void
    {
        $id = (int)($request->param('id') ?? 0) ?: null;
        $in = new Input($request->body());
        $code = $in->str('code', false, 20, 'Code');
        $data = ['name' => $in->str('name', true, 160, 'Group name'), 'notes' => $in->str('notes', false, 255), 'is_active' => $in->bool('is_active', true) ? 1 : 0];
        $schools = $in->has('school_ids') ? $in->ids('school_ids', false, 200, 'branch') : null;
        $loaded = EditVersion::from($request->body());
        $in->done();
        $row = Database::transaction(function () use ($request, $id, $code, $data, $schools, $loaded) {
            $data['code'] = $code !== null ? strtoupper($code) : strtoupper(substr(preg_replace('/[^A-Za-z0-9]/', '', $data['name']), 0, 10)) . ($id ? '' : '');
            if (Database::value('SELECT 1 FROM school_groups WHERE code = ? AND id <> ?', [$data['code'], $id ?? 0])) {
                if ($code !== null) throw AppException::conflict('Code ' . $data['code'] . ' is already used.');
                $data['code'] = substr($data['code'], 0, 14) . '-' . random_int(10, 99);
            }
            if ($id) {
                $old = Database::fetch('SELECT * FROM school_groups WHERE id = ? FOR UPDATE', [$id]);
                if (!$old) throw AppException::notFound('School group');
                if ($code === null) $data['code'] = $old['code'];
                EditVersion::assert($old, $loaded, 'School group ' . $old['name']);
                [$o, $n] = Audit::diff($old, $data);
                if ($n) { EditVersion::update('school_groups', $data, $id, (int)$old['version'], 'School group ' . $old['name']); Audit::log($request, 'school_group_updated', 'school_groups', $id, $o, $n); }
            } else {
                $id = Database::insert('school_groups', $data);
                Audit::log($request, 'school_group_created', 'school_groups', $id, null, $data);
            }
            if ($schools !== null) {
                foreach ($schools as $sid) if (!Database::value('SELECT 1 FROM schools WHERE id = ?', [$sid])) throw AppException::validation(['school_ids' => 'School not found']);
                Database::execute('UPDATE schools SET group_id = NULL WHERE group_id = ?', [$id]);
                if ($schools) Database::execute('UPDATE schools SET group_id = ? WHERE id IN (' . Database::placeholders($schools) . ')', [$id, ...$schools]);
            }
            return Database::fetch('SELECT * FROM school_groups WHERE id = ?', [$id]);
        });
        Response::success(Cast::row($row, [], ['is_active'], ['version']), 'School group saved', $request->param('id') ? 200 : 201);
    }
}
