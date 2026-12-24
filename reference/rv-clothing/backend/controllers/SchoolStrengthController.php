<?php
declare(strict_types=1);

/**
 * Student strength and last seasons' sales — two of the three inputs of a school production plan
 * (docs/SCHOOL-PRODUCTION-PLAN.md §3, §4.1).
 *
 *   GET    /school-strength?school_id=&season=      the class × boys / girls grid, the seasons on file, the classes the
 *                                                   school's patterns name
 *   PUT    /school-strength                         { school_id, season, rows: [{ class_label, boys, girls }], versions? }
 *   GET    /sales-history?school_id=&season=        imported sales (pieces by garment, pattern and size)
 *   DELETE /sales-history?school_id=&season=        remove one season's imported sales for a school
 *
 * Both are also imported from a spreadsheet (Settings → Data import: "Student strength", "Sales history").
 * This system's own bills and orders are never copied into sales_history: a plan reads them live.
 */
class SchoolStrengthController
{
    public function show(Request $request): void
    {
        $school = (int)$request->query('school_id', 0);
        if (!$school || !Database::value('SELECT 1 FROM schools WHERE id = ?', [$school])) throw AppException::validation(['school_id' => 'Choose a school']);
        $seasons = Database::fetchAll('SELECT season, SUM(students) AS students, MAX(updated_at) AS updated_at FROM school_strength WHERE school_id = ? GROUP BY season ORDER BY season DESC', [$school]);
        $season = (string)ProductionPlans::normaliseSeason((string)$request->query('season', '')) ?: ((string)ProductionPlans::normaliseSeason((string)($seasons[0]['season'] ?? Database::value('SELECT season FROM schools WHERE id = ?', [$school]))));
        Response::success(self::grid($school, $season) + [
            'seasons' => Cast::rows($seasons, [], [], ['students']),
            'pattern_classes' => self::patternClasses($school),
        ]);
    }

    /** The grid for one school and season. */
    public static function grid(int $school, string $season): array
    {
        $season = (string)ProductionPlans::normaliseSeason($season);
        $by = [];
        foreach (Database::fetchAll('SELECT class_label, gender, students, source, version, updated_at FROM school_strength WHERE school_id = ? AND season = ?', [$school, $season]) as $r) {
            $by[$r['class_label']][$r['gender']] = $r;
        }
        $rows = [];
        foreach (ClassLabels::sort(array_keys($by)) as $c) {
            $b = $by[$c]['boys'] ?? null;
            $g = $by[$c]['girls'] ?? null;
            $rows[] = [
                'class_label' => $c, 'class_name' => ClassLabels::show($c), 'boys' => $b ? (int)$b['students'] : 0, 'girls' => $g ? (int)$g['students'] : 0,
                'source' => ($b['source'] ?? null) === 'imported' || ($g['source'] ?? null) === 'imported' ? 'imported' : 'typed',
                'versions' => ['boys' => $b ? (int)$b['version'] : null, 'girls' => $g ? (int)$g['version'] : null],
            ];
        }
        return [
            'school_id' => $school, 'season' => $season, 'rows' => $rows,
            'totals' => ['boys' => array_sum(array_column($rows, 'boys')), 'girls' => array_sum(array_column($rows, 'girls')), 'students' => array_sum(array_column($rows, 'boys')) + array_sum(array_column($rows, 'girls'))],
        ];
    }

    /** Classes named by the school's patterns (and patterns for every school), so the grid can offer them. */
    private static function patternClasses(int $school): array
    {
        $all = [];
        foreach (Database::fetchColumn('SELECT g.classes FROM pattern_groups g JOIN patterns p ON p.id = g.pattern_id WHERE p.is_active = 1 AND (p.school_id = ? OR p.school_id IS NULL)', [$school]) as $list) {
            foreach (explode(',', (string)$list) as $c) if ($c !== '') $all[$c] = true;
        }
        return ClassLabels::sort(array_map('strval', array_keys($all)));
    }

    // PUT /school-strength — the whole grid of one season; classes left out are removed.
    public function save(Request $request): void
    {
        $in = new Input($request->body());
        $school = $in->int('school_id', true, 1, PHP_INT_MAX, 'School');
        $season = $in->str('season', true, 20, 'Season');
        $rows = $in->rows('rows', false, 60, 'class');
        $versions = $in->raw('versions');
        $in->done();
        if (!Database::value('SELECT 1 FROM schools WHERE id = ?', [$school])) throw AppException::validation(['school_id' => 'School not found']);
        $season = (string)ProductionPlans::normaliseSeason((string)$season);
        if (preg_match('/\d/', $season) && ProductionPlans::seasonRange($season) === null) {
            throw AppException::validation(['season' => 'Write the season as years, like 2027-28']);
        }
        $want = [];
        foreach ($rows as $i => $r) {
            $ri = new Input($r);
            $label = ClassLabels::normalise((string)($ri->str('class_label', true, 30, 'Class') ?? ''));
            $boys = $ri->int('boys', false, 0, 100000, 'Boys') ?? 0;
            $girls = $ri->int('girls', false, 0, 100000, 'Girls') ?? 0;
            $in->absorb($ri, "rows.$i");
            if ($label === '') continue;
            if (isset($want[$label])) throw AppException::validation(["rows.$i.class_label" => 'Class ' . ClassLabels::show($label) . ' is in the grid twice']);
            $want[$label] = ['boys' => $boys, 'girls' => $girls];
        }
        $in->done();
        $uid = (int)$request->user['user_id'];
        $result = Database::transaction(function () use ($request, $school, $season, $want, $versions, $uid) {
            $old = [];
            foreach (Database::fetchAll('SELECT * FROM school_strength WHERE school_id = ? AND season = ? FOR UPDATE', [$school, $season]) as $r) $old[$r['class_label'] . '|' . $r['gender']] = $r;
            $changed = 0;
            foreach ($want as $classKey => $n) {
                $label = (string)$classKey;
                foreach (['boys', 'girls'] as $sex) {
                    $k = "$label|$sex";
                    $cur = $old[$k] ?? null;
                    $loaded = EditVersion::fromSet($versions, $k);
                    if ($cur) {
                        EditVersion::assert($cur, $loaded, 'The strength of class ' . ClassLabels::show($label));
                        if ((int)$cur['students'] !== $n[$sex]) {
                            Database::execute("UPDATE school_strength SET students = ?, source = 'typed', updated_by = ?, version = version + 1 WHERE id = ?", [$n[$sex], $uid, (int)$cur['id']]);
                            $changed++;
                        }
                        unset($old[$k]);
                    } elseif ($n[$sex] > 0) {
                        Database::insert('school_strength', ['school_id' => $school, 'season' => $season, 'class_label' => $label, 'gender' => $sex, 'students' => $n[$sex], 'source' => 'typed', 'updated_by' => $uid]);
                        $changed++;
                    }
                }
            }
            foreach ($old as $r) { Database::execute('DELETE FROM school_strength WHERE id = ?', [(int)$r['id']]); $changed++; }
            if ($changed) Audit::log($request, 'school_strength_saved', 'schools', $school, null, ['season' => $season, 'classes' => count($want), 'students' => array_sum(array_map(fn($n) => $n['boys'] + $n['girls'], $want))]);
            return $changed;
        });
        Response::success(self::grid($school, $season), $result ? 'Strength saved' : 'Nothing changed');
    }

    // GET /sales-history?school_id=&season=
    public function history(Request $request): void
    {
        $where = ' WHERE 1 = 1';
        $params = [];
        if ($s = (int)$request->query('school_id', 0)) { $where .= ' AND h.school_id = ?'; $params[] = $s; }
        if (($season = (string)ProductionPlans::normaliseSeason((string)$request->query('season', ''))) !== '') { $where .= ' AND h.season = ?'; $params[] = $season; }
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') { $where .= ' AND (i.name LIKE ? OR v.variant_sku LIKE ? OR p.code LIKE ? OR p.name LIKE ?)'; array_push($params, ...array_fill(0, 4, "%$search%")); }
        [$rows, $pg] = ListQuery::run($request,
            'h.*, s.name AS school_name, i.name AS item_name, v.size, v.variant_sku, p.code AS pattern_code, p.name AS pattern_name, j.file_name',
            'FROM sales_history h JOIN schools s ON s.id = h.school_id JOIN items i ON i.id = h.item_id JOIN item_variants v ON v.id = h.variant_id
             LEFT JOIN patterns p ON p.id = h.pattern_id LEFT JOIN import_jobs j ON j.id = h.import_job_id' . $where,
            $params, ['school' => 's.name', 'season' => 'h.season', 'item' => 'i.name', 'size' => 'v.sort_order', 'qty' => 'h.qty'], 'item');
        $seasons = Database::fetchAll('SELECT h.school_id, s.name AS school_name, h.season, COUNT(*) AS lines_count, SUM(h.qty) AS pieces FROM sales_history h JOIN schools s ON s.id = h.school_id GROUP BY h.school_id, s.name, h.season ORDER BY s.name, h.season DESC');
        Response::paginated(Cast::rows($rows, ['qty'], [], ['school_id', 'item_id', 'variant_id', 'pattern_id', 'import_job_id']), $pg, 200,
            ['summary' => ['seasons' => Cast::rows($seasons, ['pieces'], [], ['school_id', 'lines_count'])]]);
    }

    // DELETE /sales-history?school_id=&season= — take one season's import out (to import it again, corrected).
    public function deleteHistory(Request $request): void
    {
        $school = (int)$request->query('school_id', 0);
        $season = (string)ProductionPlans::normaliseSeason((string)$request->query('season', ''));
        if (!$school || $season === '') throw AppException::validation(['season' => 'Say which school and season to remove']);
        $n = Database::transaction(function () use ($request, $school, $season) {
            $n = Database::execute('DELETE FROM sales_history WHERE school_id = ? AND season = ?', [$school, $season]);
            if ($n) Audit::log($request, 'sales_history_removed', 'schools', $school, ['season' => $season, 'lines' => $n], null);
            return $n;
        });
        Response::success(['removed' => $n], $n ? "Removed $n line" . ($n === 1 ? '' : 's') . " of $season" : 'Nothing to remove');
    }
}
