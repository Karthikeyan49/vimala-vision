<?php
declare(strict_types=1);

/**
 * PR-03 Cutting & Yield — plan the cut, then post it (database/004_cutting.sql).
 *
 * Meeting 2, in the client's words: "When fabric comes in we want to know how many sets can be
 * cut without wastage — one set, two sets, three sets; single size or mixed sizes for the least
 * wastage — shown BEFORE we cut. Once cut, the main fabric stock must reduce and the cut pieces
 * appear; what is left goes back to stock or to scrap; the wastage is recorded separately."
 *
 *   POST /cutting/plan   the calculator (services/CutPlanner.php) on a roll or a size mix, using the
 *                        school + pattern's cutting standard (PR-01) for the metres per set.
 *   POST /cut-orders     post a cut: for each roll, the metres left after cutting are measured;
 *                        the pieces' metres (by the standard) leave the roll as cut_consume, the
 *                        rest of what was used as cut_waste, and a too-short end can be scrapped
 *                        (remnant_scrap). The pieces (cut-kit sets) come in as cut_output.
 *   POST /cut-orders/{id}/cancel   undo a cut while its pieces are still on the shelf.
 *
 * The same cut is done at the warehouse (for sale or for a job card) and at a school stall, where
 * rolls are cut into pieces for parents during the season.
 */
class CutOrderController
{
    private const SORT = ['cut_no' => 'c.cut_no', 'date' => 'c.cut_date', 'location' => 'l.name', 'wastage' => 'c.metres_wastage'];

    // GET /cut-orders?location_id=&school_id=&purpose=&from=&to=&search=
    public function index(Request $request): void
    {
        $params = [];
        $where = " WHERE c.status = 'posted'";
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND c.location_id = ?'; $params[] = $loc; }
        if ($sch = (int)$request->query('school_id', 0)) { $where .= ' AND c.school_id = ?'; $params[] = $sch; }
        $purpose = (string)$request->query('purpose', '');
        if (in_array($purpose, ['sale', 'production'], true)) { $where .= ' AND c.purpose = ?'; $params[] = $purpose; }
        if ($from = (string)$request->query('from', '')) { $where .= ' AND c.cut_date >= ?'; $params[] = $from; }
        if ($to = (string)$request->query('to', '')) { $where .= ' AND c.cut_date <= ?'; $params[] = $to; }
        if ((string)$request->query('tab', '') === 'cancelled') $where = str_replace("c.status = 'posted'", "c.status = 'cancelled'", $where);
        $search = trim((string)$request->query('search', ''));
        if ($search !== '') {
            $where .= ' AND (c.cut_no LIKE ? OR i.name LIKE ? OR s.name LIKE ? OR EXISTS (SELECT 1 FROM cut_order_rolls cr JOIN fabric_rolls fr ON fr.id = cr.roll_id WHERE cr.cut_id = c.id AND fr.roll_no LIKE ?))';
            array_push($params, "%$search%", "%$search%", "%$search%", "%$search%");
        }
        $where .= Scope::sql($request->user, 'c.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            "c.*, l.name AS location_name, l.type AS location_type, i.name AS output_name, s.name AS school_name, fi.name AS fabric_name, w.wo_no, u.name AS created_by_name,
             st.name AS cutter_name, p.name AS pattern_name,
             (SELECT GROUP_CONCAT(CONCAT(COALESCE(v.size,'-'), ' × ', TRIM(TRAILING '.000' FROM cl.qty_sets)) ORDER BY v.sort_order SEPARATOR ', ')
                FROM cut_order_lines cl JOIN item_variants v ON v.id = cl.variant_id WHERE cl.cut_id = c.id) AS size_mix,
             (SELECT COUNT(*) FROM cut_order_rolls cr WHERE cr.cut_id = c.id) AS roll_count",
            'FROM cut_orders c JOIN locations l ON l.id = c.location_id JOIN items i ON i.id = c.output_item_id
             JOIN item_variants fv ON fv.id = c.fabric_variant_id JOIN items fi ON fi.id = fv.item_id
             LEFT JOIN schools s ON s.id = c.school_id LEFT JOIN work_orders w ON w.id = c.wo_id LEFT JOIN users u ON u.user_id = c.created_by
             LEFT JOIN staff st ON st.id = c.cutter_id LEFT JOIN patterns p ON p.id = c.pattern_id' . $where,
            $params, self::SORT, 'date', 'desc');
        $sp = [];
        $sum = Database::fetch("SELECT COUNT(*) AS n, COALESCE(SUM(pieces_sets),0) AS sets, COALESCE(SUM(metres_before - metres_remnant),0) AS used,
              COALESCE(SUM(metres_wastage + metres_scrapped),0) AS waste,
              COALESCE(SUM(purpose = 'sale'),0) AS sale, COALESCE(SUM(purpose = 'production'),0) AS prod
              FROM cut_orders c WHERE c.status = 'posted' AND c.cut_date >= DATE_SUB(CURDATE(), INTERVAL 30 DAY)" . Scope::sql($request->user, 'c.location_id', $sp), $sp);
        Response::paginated(self::cast($rows), $pg, 200, ['summary' => [
            'counts' => ['sale' => (int)$sum['sale'], 'production' => (int)$sum['prod']],
            'last30' => ['cuts' => (int)$sum['n'], 'sets' => (float)$sum['sets'], 'metres_used' => round((float)$sum['used'], 3), 'wastage' => round((float)$sum['waste'], 3),
                         'wastage_pct' => (float)$sum['used'] > 0 ? round((float)$sum['waste'] / (float)$sum['used'] * 100, 1) : 0.0],
        ]]);
    }

    // GET /cut-orders/{id}
    public function show(Request $request): void
    {
        $c = self::load((int)$request->param('id'));
        Scope::assert($request, (int)$c['location_id']);
        Response::success($c);
    }

    /**
     * POST /cutting/plan
     * { output_item_id, school_id?, location_id?, mode: "roll" | "requirement",
     *   roll: { roll_id? | metres? },                       // mode roll
     *   caps?: { <variant_id>: max sets }, weights?: { <variant_id>: n },
     *   lines?: [{ variant_id, qty }] }                     // mode requirement
     */
    public function plan(Request $request): void
    {
        $in = new Input($request->body());
        $item = $in->int('output_item_id', true, 1, PHP_INT_MAX, 'Cut piece / garment');
        $school = $in->int('school_id', false, 1);
        $pattern = $in->int('pattern_id', false, 1);
        $woId = $in->int('wo_id', false, 1);
        $planId = $in->int('plan_id', false, 1) ?? 0;
        $loc = $in->int('location_id', false, 1);
        $mode = $in->enum('mode', ['roll', 'requirement'], false, 'roll');
        $roll = is_array($in->raw('roll')) ? $in->raw('roll') : [];
        $caps = is_array($in->raw('caps')) ? $in->raw('caps') : [];
        $weights = is_array($in->raw('weights')) ? $in->raw('weights') : [];
        $rows = $mode === 'requirement' ? $in->rows('lines', true, 60, 'size') : [];
        $in->done();
        if ($loc) Scope::assert($request, $loc);
        if ($woId) {
            $wo = Database::fetch('SELECT school_id, pattern_id, plan_id FROM work_orders WHERE id = ?', [$woId]);
            if ($wo) {
                $school ??= $wo['school_id'] !== null ? (int)$wo['school_id'] : null;
                $pattern ??= $wo['pattern_id'] !== null ? (int)$wo['pattern_id'] : null;
                if (!$planId && !empty($wo['plan_id'])) $planId = (int)$wo['plan_id'];
            }
        }

        $std = BomController::standardFor($item, $school, $pattern);
        $opts = ['end_loss' => Settings::num('roll_end_loss_m', 0.1), 'min_usable' => self::minUsable($std)];
        $missing = array_values(array_map(fn($s) => $s['size'] ?? 'all sizes', array_filter($std['sizes'], fn($s) => !$s['metres_per_pc'])));
        $context = ['standard' => $std, 'missing' => $missing, 'settings' => $opts];

        if ($mode === 'roll') {
            $length = null;
            $rollRow = null;
            if (!empty($roll['roll_id'])) {
                $rollRow = RollController::load((int)$roll['roll_id'], $request);
                if ($loc) {
                    $vid = (int)$rollRow['variant_id'];
                    $lotFree = max(0.0, Stock::bucket($vid, $loc, $rollRow['lot_no'], 'on_hand') - Stock::bucket($vid, $loc, $rollRow['lot_no'], 'reserved'));
                    $length = round(min($lotFree, self::freeFabricForCut($vid, $loc, $planId, $woId)), 3);
                } else {
                    $length = (float)$rollRow['metres_left'];
                }
                if ($std['fabric_variant_id'] && (int)$rollRow['variant_id'] !== (int)$std['fabric_variant_id']) {
                    $context['warning'] = 'This roll is ' . $rollRow['fabric_name'] . ', but the standard is cut from ' . $std['fabric_label'] . '.';
                }
            } elseif (isset($roll['metres']) && is_numeric($roll['metres'])) {
                $length = (float)$roll['metres'];
            }
            if (!$length || $length <= 0) throw AppException::validation(['roll' => 'Scan a roll or enter the metres on it']);
            // The sizes at a batch of $batch sets: the cut order reads the slab from the whole
            // cut's sets, so every option here is worked out at its own batch size.
            $sizesAt = function (?int $batch, bool $perSize = false) use ($std, $caps, $weights, $length): array {
                $out = [];
                foreach ($std['sizes'] as $s) {
                    if (!$s['metres_per_pc']) continue;
                    $m = (float)$s['metres_per_pc'];
                    $n = $perSize ? (int)floor($length / $m) : (int)$batch;
                    if ($s['bom_id'] && $s['slabs']) $m = BomController::metresFor(['id' => $s['bom_id'], 'metres_per_pc' => $m], $n);
                    $key = (string)$s['variant_id'];
                    $out[] = ['key' => $s['variant_id'], 'label' => $s['size'] ?? 'Free size', 'metres' => $m,
                              'cap' => isset($caps[$key]) && $caps[$key] !== '' && $caps[$key] !== null ? max(0, (int)$caps[$key]) : null,
                              'weight' => isset($weights[$key]) ? max(0, (int)$weights[$key]) : 1];
                }
                return $out;
            };
            $base = $sizesAt(1);
            if (!$base) throw AppException::businessRule('No cutting standard for this item yet — set its metres per size in Cutting Standards first.');
            // One size only: that size's own count is the batch.
            $result = CutPlanner::forRoll($length, $sizesAt(null, true), $opts);
            // A mix: worked at the standard figures, then again at the slab its total falls in (at most twice,
            // a cheaper slab giving more sets), kept only while the batch still reaches that slab.
            foreach (['mixed', 'balanced'] as $kind) {
                $mix = CutPlanner::forRoll($length, $base, $opts)[$kind];
                for ($i = 0; $i < 2; $i++) {
                    $try = CutPlanner::forRoll($length, $sizesAt($mix['sets']), $opts)[$kind];
                    if ($try['sets'] <= $mix['sets'] || $sizesAt($try['sets']) != $sizesAt($mix['sets'])) break;
                    $mix = $try;
                }
                $result[$kind] = $mix;
            }
            Response::success($context + ['mode' => 'roll', 'roll' => $rollRow, 'result' => $result]);
        }

        // Requirement: a size mix → metres and a roll-by-roll plan from the rolls at the location.
        $batch = 0;
        $want = [];
        foreach ($rows as $r) {
            $q = (int)($r['qty'] ?? 0);
            if ($q > 0) { $want[(int)($r['variant_id'] ?? 0)] = $q; $batch += $q; }
        }
        if (!$want) throw AppException::validation(['lines' => 'Enter how many of each size are wanted']);
        $lines = [];
        foreach ($std['sizes'] as $s) {
            if (!isset($want[$s['variant_id']])) continue;
            if (!$s['metres_per_pc']) throw AppException::businessRule('Size ' . ($s['size'] ?? '') . ' has no cutting standard yet.');
            $m = $s['bom_id'] ? BomController::metresFor(['id' => $s['bom_id'], 'metres_per_pc' => $s['metres_per_pc']], $batch) : (float)$s['metres_per_pc'];
            $lines[] = ['key' => $s['variant_id'], 'label' => $s['size'] ?? 'Free size', 'qty' => $want[$s['variant_id']], 'metres' => $m];
        }
        $fabric = (int)($std['fabric_variant_id'] ?? 0);
        $rolls = ($fabric && $loc) ? self::rollsAt($fabric, $loc, $planId, $woId) : [];
        Response::success($context + ['mode' => 'requirement', 'batch' => $batch, 'result' => CutPlanner::forRequirement($lines, $rolls, $opts)]);
    }

    /**
     * POST /cutting/plan-set — the planner for a set cut from two or more fabrics (brief v2 I1; CUT-05, CUT-06).
     * { output_item_id, school_id?, location_id?, mode: "single" | "requirement",
     *   variant_id, rolls: [{ component_no?, roll_id? | metres }]   (single: one size, the rolls of each fabric)
     *   lines: [{ variant_id, qty }] }                               (requirement: a size mix against the rolls at the location)
     * Single: the most complete sets, the metres of each fabric, the fabric that limits the count and what each roll has left.
     * Requirement: the metres of each fabric, what is short, and — when short — the nearest mix that fits, never adding a size
     * or more of a size than was asked for.
     */
    public function planSet(Request $request): void
    {
        $in = new Input($request->body());
        $item = $in->int('output_item_id', true, 1, PHP_INT_MAX, 'Cut set');
        $school = $in->int('school_id', false, 1);
        $pattern = $in->int('pattern_id', false, 1);
        $woId = $in->int('wo_id', false, 1);
        $planId = $in->int('plan_id', false, 1) ?? 0;
        $loc = $in->int('location_id', false, 1);
        $mode = $in->enum('mode', ['single', 'requirement'], false, 'single');
        $variant = $mode === 'single' ? $in->int('variant_id', true, 1, PHP_INT_MAX, 'Size') : null;
        $rollRows = $mode === 'single' ? $in->rows('rolls', true, 60, 'roll') : [];
        $lineRows = $mode === 'requirement' ? $in->rows('lines', true, 60, 'size') : [];
        $in->done();
        if ($loc) Scope::assert($request, $loc);
        if ($woId) {
            $wo = Database::fetch('SELECT school_id, pattern_id, plan_id FROM work_orders WHERE id = ?', [$woId]);
            if ($wo) {
                $school ??= $wo['school_id'] !== null ? (int)$wo['school_id'] : null;
                $pattern ??= $wo['pattern_id'] !== null ? (int)$wo['pattern_id'] : null;
                if (!$planId && !empty($wo['plan_id'])) $planId = (int)$wo['plan_id'];
            }
        }
        $std = BomController::standardFor($item, $school, $pattern);
        $comps = [];
        foreach ($std['components'] as $c) if ($c['fabric_variant_id']) $comps[(int)$c['component_no']] = $c;
        if (!$comps) throw AppException::businessRule('No cutting standard for this set yet — set its fabrics and metres in Cutting Standards first.');
        $opts = ['end_loss' => Settings::num('roll_end_loss_m', 0.1), 'min_usable' => self::minUsable($std)];
        $endCm = CutPlanner::cm($opts['end_loss']);
        $sizeOf = [];
        foreach ($std['sizes'] as $s) $sizeOf[$s['variant_id']] = $s['size'] ?? 'Free size';
        $head = ['standard' => ['item' => $std['item'], 'pattern' => $std['pattern'], 'components' => array_values(array_map(fn($c) => [
            'component_no' => $c['component_no'], 'component' => $c['component'], 'fabric_variant_id' => $c['fabric_variant_id'], 'fabric_label' => $c['fabric_label']], $comps))], 'settings' => $opts];

        if ($mode === 'single') {
            if (!isset($sizeOf[$variant])) throw AppException::validation(['variant_id' => 'Choose a size of ' . $std['item']['name']]);
            $rolls = array_fill_keys(array_keys($comps), []);
            $leftFreeByFab = [];
            foreach ($rollRows as $i => $r) {
                $ri = new Input($r);
                $rid = $ri->int('roll_id', false, 1);
                $no = $ri->int('component_no', false, 1, 3, 'Fabric no.');
                $metres = $ri->num('metres', false, 0.01, 100000, 'Metres');
                $ri->done();
                if ($rid) {
                    $roll = RollController::load($rid, $request);
                    if ($loc) {
                        $vid = (int)$roll['variant_id'];
                        $leftFreeByFab[$vid] ??= self::freeFabricForCut($vid, $loc, $planId, $woId);
                        $lotFree = max(0.0, Stock::bucket($vid, $loc, $roll['lot_no'], 'on_hand') - Stock::bucket($vid, $loc, $roll['lot_no'], 'reserved'));
                        $len = round(min($lotFree, $leftFreeByFab[$vid]), 3);
                        $leftFreeByFab[$vid] = round(max(0.0, $leftFreeByFab[$vid] - $len), 3);
                    } else {
                        $len = (float)$roll['metres_left'];
                    }
                    $no = null;
                    foreach ($comps as $cn => $c) if ((int)$c['fabric_variant_id'] === (int)$roll['variant_id']) { $no = $cn; break; }
                    if (!$no) throw AppException::validation(["rolls.$i" => $roll['roll_no'] . ' is ' . $roll['fabric_name'] . ', which is not a fabric of this set']);
                    $rolls[$no][] = ['roll_id' => $rid, 'label' => $roll['roll_no'], 'metres' => $len];
                } elseif ($metres) {
                    $no ??= 1;
                    if (!isset($comps[$no])) throw AppException::validation(["rolls.$i" => 'This set has no fabric no. ' . $no]);
                    $rolls[$no][] = ['roll_id' => null, 'label' => Stock::fmt($metres) . ' m', 'metres' => $metres];
                } else {
                    throw AppException::validation(["rolls.$i" => 'Scan a roll or enter its metres']);
                }
            }
            foreach ($comps as $no => $c) if (!$rolls[$no]) throw AppException::validation(['rolls' => 'Add a roll of ' . $c['component'] . ' (' . $c['fabric_label'] . ')']);
            // Pieces never span two rolls: each roll gives whole sets of each fabric, after its end loss.
            $calc = function (int $batch) use ($comps, $rolls, $variant, $endCm, $sizeOf): array {
                $out = [];
                foreach ($comps as $no => $c) {
                    $m = BomController::componentMetres($c, $variant, max(1, $batch));
                    if (!$m) throw AppException::businessRule('Size ' . $sizeOf[$variant] . ' has no ' . $c['component'] . ' metres in the cutting standard yet.');
                    $per = CutPlanner::cm($m);
                    $caps = array_map(fn($r) => intdiv(max(0, CutPlanner::cm((float)$r['metres']) - $endCm), $per), $rolls[$no]);
                    $out[$no] = ['metres_per_set' => $m, 'per_cm' => $per, 'caps' => $caps, 'possible' => array_sum($caps)];
                }
                return $out;
            };
            $res = $calc(1);
            $sets = min(array_column($res, 'possible'));
            $again = $calc($sets);                               // the slab the batch falls in (a cheaper slab gives more)
            if (min(array_column($again, 'possible')) >= $sets) { $res = $again; $sets = min(array_column($res, 'possible')); }
            $limiting = null;
            $components = [];
            foreach ($comps as $no => $c) {
                $r = $res[$no];
                if ($limiting === null && $r['possible'] === $sets) $limiting = ['component_no' => $no, 'component' => $c['component'], 'fabric_label' => $c['fabric_label']];
                $left = $sets;
                $rollOut = [];
                foreach ($rolls[$no] as $k => $roll) {
                    $take = min($left, $r['caps'][$k]);
                    $left -= $take;
                    $lenCm = CutPlanner::cm((float)$roll['metres']);
                    $rest = CutPlanner::leftover(CutPlanner::m($lenCm - $take * $r['per_cm']), $opts['min_usable']);
                    $rollOut[] = ['roll_id' => $roll['roll_id'], 'label' => $roll['label'], 'metres' => round((float)$roll['metres'], 3), 'can_give' => $r['caps'][$k],
                                  'sets' => $take, 'metres_used' => CutPlanner::m($take * $r['per_cm']), 'left' => $rest['metres'], 'left_usable' => $rest['usable']];
                }
                $components[] = ['component_no' => $no, 'component' => $c['component'], 'fabric_label' => $c['fabric_label'], 'metres_per_set' => $r['metres_per_set'],
                                 'possible' => $r['possible'], 'metres' => CutPlanner::m($sets * $r['per_cm']), 'rolls' => $rollOut];
            }
            Response::success($head + ['mode' => 'single', 'variant_id' => $variant, 'size' => $sizeOf[$variant], 'sets' => $sets, 'limiting' => $limiting, 'components' => $components]);
        }

        // Requirement: a size mix against each fabric's rolls at the location.
        $want = [];
        foreach ($lineRows as $r) {
            $q = (int)($r['qty'] ?? 0);
            $vid = (int)($r['variant_id'] ?? 0);
            if ($q <= 0) continue;
            if (!isset($sizeOf[$vid])) throw AppException::validation(['lines' => 'A size does not belong to ' . $std['item']['name']]);
            $want[$vid] = ($want[$vid] ?? 0) + $q;
        }
        if (!$want) throw AppException::validation(['lines' => 'Enter how many of each size are wanted']);
        $rollsOf = [];
        foreach ($comps as $no => $c) $rollsOf[$no] = $loc ? self::rollsAt((int)$c['fabric_variant_id'], $loc, $planId, $woId) : [];
        $run = function (array $mix) use ($comps, $rollsOf, $sizeOf, $opts, $loc): array {
            $batch = array_sum($mix);
            $out = [];
            foreach ($comps as $no => $c) {
                $lines = [];
                foreach ($mix as $vid => $q) {
                    if ($q <= 0) continue;
                    $m = BomController::componentMetres($c, $vid, max(1, $batch));
                    if (!$m) throw AppException::businessRule('Size ' . $sizeOf[$vid] . ' has no ' . $c['component'] . ' metres in the cutting standard yet.');
                    $lines[] = ['key' => $vid, 'label' => $sizeOf[$vid], 'qty' => $q, 'metres' => $m];
                }
                $r = CutPlanner::forRequirement($lines, $rollsOf[$no], $opts);
                $out[$no] = ['component_no' => $no, 'component' => $c['component'], 'fabric_label' => $c['fabric_label'], 'lines' => $lines] + $r;
                if (!$loc) { $out[$no]['metres_short'] = 0.0; $out[$no]['short'] = []; $out[$no]['plan'] = []; $out[$no]['metres_available'] = null; }
            }
            return $out;
        };
        $res = $run($want);
        $isShort = fn(array $r) => array_sum(array_column($r, 'metres_short')) > 0;
        $fits = null;
        if ($loc && $isShort($res)) {
            // Two mixes that fit every fabric, for the cutter to choose: 'even' takes a share off every size, 'most' gives the most sets
            // (it drops the sizes that need the most cloth).
            $reduce = function (string $how) use ($want, $res, $run, $isShort, $sizeOf): array {
                $mix = $want;
                $try = $res;
                for ($guard = array_sum($want); $guard > 0 && $isShort($try) && array_sum($mix) > 0; $guard--) {
                    $worst = null;
                    foreach ($try as $no => $r) if ($worst === null || $r['metres_short'] > $try[$worst]['metres_short']) $worst = $no;
                    $pick = null;
                    $best = -1.0;
                    foreach ($try[$worst]['lines'] as $l) {
                        if ($mix[$l['key']] <= 0) continue;
                        $score = $how === 'most' ? $l['metres'] : $mix[$l['key']] / max(1, $want[$l['key']]) + $l['metres'] / 1000;
                        if ($score > $best) { $pick = $l['key']; $best = $score; }
                    }
                    if ($pick === null) break;
                    $mix[$pick]--;
                    $try = $run(array_filter($mix));
                }
                return ['choice' => $how, 'sets' => array_sum($mix), 'lines' => array_values(array_map(fn($vid) => ['variant_id' => $vid, 'size' => $sizeOf[$vid], 'wanted' => $want[$vid], 'qty' => $mix[$vid]], array_keys($mix))),
                    'components' => array_values(array_map(fn($r) => ['component_no' => $r['component_no'], 'component' => $r['component'], 'metres_needed' => $r['metres_needed'], 'wastage' => $r['wastage'] ?? 0, 'remnant' => $r['remnant'] ?? 0], $try))];
            };
            $fits = $reduce('even');
            $fits['other'] = $reduce('most');
        }
        Response::success($head + ['mode' => 'requirement', 'batch' => array_sum($want), 'short' => $loc ? $isShort($res) : null, 'components' => array_values($res), 'fits' => $fits]);
    }

    /** The shortest end worth keeping: the general limit, or the shortest cut of the set when that is longer (0.80 m gives nothing). */
    private static function minUsable(array $std): float
    {
        $cuts = [];
        foreach ($std['components'] ?: [['sizes' => $std['sizes']]] as $c) foreach ($c['sizes'] as $s) if ((float)$s['metres_per_pc'] > 0) $cuts[] = (float)$s['metres_per_pc'];
        return max(Settings::num('min_usable_remnant_m', 0.5), $cuts ? min($cuts) : 0.0);
    }

    /** Unallocated free metres of a fabric available for cutting at a location (aligned with store()). */
    private static function freeFabricForCut(int $fabric, int $loc, int $planId = 0, ?int $woId = null): float
    {
        $free = ProductionPlans::freeForPlan($planId, $fabric, $loc);
        if ($woId) {
            $free += (float)Database::value(
                'SELECT COALESCE(SUM(open_qty), 0) FROM wo_reservations WHERE wo_id = ? AND variant_id = ? AND location_id = ?',
                [$woId, $fabric, $loc]
            );
        }
        return round($free, 3);
    }

    /** The usable rolls (and loose lots) of a fabric at a location, capped by unreserved / unheld free fabric, shortest first. */
    private static function rollsAt(int $fabric, int $loc, int $planId = 0, ?int $woId = null): array
    {
        $leftFree = self::freeFabricForCut($fabric, $loc, $planId, $woId);
        if ($leftFree <= 0.0004) return [];
        $rolls = [];
        foreach (Database::fetchAll(
            "SELECT b.lot_no, b.on_hand, b.reserved, r.id AS roll_id, r.roll_no
               FROM stock_balances b
               LEFT JOIN fabric_rolls r ON r.variant_id = b.variant_id AND r.lot_no = b.lot_no
              WHERE b.variant_id = ? AND b.location_id = ? AND b.on_hand > b.reserved
                AND (r.id IS NULL OR r.status <> 'scrapped')
              ORDER BY b.on_hand",
            [$fabric, $loc]
        ) as $b) {
            $lotFree = max(0.0, round((float)$b['on_hand'] - (float)$b['reserved'], 3));
            $usable = min($lotFree, $leftFree);
            if ($usable <= 0.0004) continue;
            $leftFree = round($leftFree - $usable, 3);
            $rolls[] = [
                'roll_id' => $b['roll_id'] !== null ? (int)$b['roll_id'] : null,
                'lot_no' => $b['lot_no'],
                'label' => $b['roll_no'] ?? ($b['lot_no'] !== '' ? 'Lot ' . $b['lot_no'] : 'Loose fabric'),
                'metres' => $usable,
            ];
        }
        return $rolls;
    }

    /**
     * POST /cut-orders  (Idempotency-Key required)
     * { location_id, output_item_id, school_id?, purpose: sale|production, wo_id?, plan_mode?, cut_date?, notes?, variance_note?,
     *   rolls: [{ roll_id? , lot_no?, metres_left, remnant_action: keep|scrap }],
     *   lines: [{ variant_id, pack_sets: 1|2|3, packs }] }
     */
    public function store(Request $request): void
    {
        $in = new Input($request->body());
        $loc = $in->int('location_id', true, 1, PHP_INT_MAX, 'Cutting location');
        $item = $in->int('output_item_id', true, 1, PHP_INT_MAX, 'Cut piece');
        $school = $in->int('school_id', false, 1);
        $purpose = $in->enum('purpose', ['sale', 'production'], false, 'sale');
        $woId = $in->int('wo_id', false, 1);
        $pattern = $in->int('pattern_id', false, 1);
        $cutter = $in->int('cutter_id', false, 1);
        $planMode = $in->enum('plan_mode', ['single', 'packs', 'mixed', 'requirement', 'manual'], false, 'manual');
        $date = $in->date('cut_date', false, 'Cut date') ?? date('Y-m-d');
        $notes = $in->str('notes', false, 255);
        $varianceNote = $in->str('variance_note', false, 255, 'Reason');
        $rollRows = $in->rows('rolls', true, 50, 'roll');
        $lineRows = $in->rows('lines', true, 60, 'size');
        $rolls = [];
        foreach ($rollRows as $i => $r) {
            $ri = new Input($r);
            $rolls[] = [
                'roll_id' => $ri->int('roll_id', false, 1),
                'component_no' => $ri->int('component_no', false, 1, 3, 'Fabric no.'),
                'lot_no' => (string)($ri->str('lot_no', false, 40) ?? ''),
                'metres_left' => $ri->num('metres_left', true, 0, 100000, 'Metres left on the roll'),
                'remnant_action' => $ri->enum('remnant_action', ['keep', 'scrap'], false, 'keep'),
            ];
            $in->absorb($ri, "rolls.$i");
        }
        $lines = [];
        foreach ($lineRows as $i => $r) {
            $li = new Input($r);
            $line = [
                'variant_id' => $li->int('variant_id', true, 1, PHP_INT_MAX, 'Size'),
                'pack_sets' => $li->int('pack_sets', false, 1, 3, 'Sets per piece') ?? 1,
                'packs' => $li->int('packs', true, 0, 100000, 'Pieces'),
            ];
            $in->absorb($li, "lines.$i");
            if ($line['packs']) $lines[] = $line;
        }
        $in->done();
        if (!$lines) throw AppException::validation(['lines' => 'Enter what was cut']);
        Scope::assert($request, $loc, 'the cutting location');
        // Alone at a stall, the cashier cuts sets for sale from the rolls there (CUT-09); everything else is for the cutting staff.
        if (!Permission::can($request->user, 'cutting.manage') && ($purpose !== 'sale' || $woId || !in_array(Stock::location($loc)['type'], ['shop', 'stall'], true))) {
            throw AppException::forbidden('You can cut sets for sale at your own shop or stall only.');
        }

        Idempotency::run($request, 'cut_orders.create', function () use ($request, $loc, $item, $school, $purpose, $woId, $pattern, $cutter, $planMode, $date, $notes, $varianceNote, $rolls, $lines) {
            $location = Stock::location($loc);
            if (!(int)$location['tracks_stock'] || !(int)$location['is_active']) throw AppException::businessRule('Choose an active stock location to cut at.');
            $out = Database::fetch('SELECT id, name, item_type, kit_fabric_variant_id, school_id FROM items WHERE id = ?', [$item]);
            if (!$out || $out['item_type'] !== 'cut_kit') throw AppException::validation(['output_item_id' => 'Cut pieces are a cut-kit item (sold in sets)']);
            $wo = $woId ? Database::fetch('SELECT * FROM work_orders WHERE id = ? FOR UPDATE', [$woId]) : null;
            if ($woId && !$wo) throw AppException::validation(['wo_id' => 'Work card not found']);
            if ($wo && (!in_array($wo['status'], ['released','fabric_issued','in_progress','part_received'], true) ||
                ($wo['school_id'] && $school && (int)$wo['school_id'] !== $school))) {
                throw AppException::validation(['wo_id' => 'Choose an open Work Card for the same school']);
            }
            if ($wo && $wo['issue_kind'] !== 'cut_pieces') {
                throw AppException::validation(['wo_id' => 'Only a cut-pieces work card can receive cut sets from a cut order.']);
            }
            if ($wo && $wo['school_id'] && !empty($out['school_id']) && (int)$out['school_id'] !== (int)$wo['school_id']) {
                throw AppException::validation(['wo_id' => $out['name'] . ' belongs to another school.']);
            }
            if ($wo && !Scope::allows($request->user, (int)$wo['unit_location_id']) && !Scope::allows($request->user, (int)$wo['receipt_location_id'])
                && !Scope::allows($request->user, (int)$wo['fabric_source_location_id'])) throw AppException::forbidden();
            if ($cutter && !Database::value('SELECT 1 FROM staff WHERE id = ? AND is_active = 1', [$cutter])) throw AppException::validation(['cutter_id' => 'Choose an active cutter']);
            $school ??= !empty($wo['school_id']) ? (int)$wo['school_id'] : null;
            $pattern ??= !empty($wo['pattern_id']) ? (int)$wo['pattern_id'] : null;
            $planId = (int)($wo['plan_id'] ?? 0);
            $std = BomController::standardFor($item, $school, $pattern);
            $bySize = [];
            foreach ($std['sizes'] as $s) $bySize[$s['variant_id']] = $s;
            $fabric = (int)($std['fabric_variant_id'] ?? 0);
            // The fabrics of the set (brief v2 I1): 1 = the main fabric, 2 and 3 cut from their own rolls.
            $comps = [];
            foreach ($std['components'] as $c) $comps[(int)$c['component_no']] = $c;
            $multi = count($comps) > 1;

            // Pieces cut, at the standard's metres per set (the batch's slab), for every fabric of the set.
            $totalSets = 0;
            foreach ($lines as $l) $totalSets += $l['packs'] * $l['pack_sets'];
            $cutLines = [];
            $piecesBy = array_fill_keys(array_keys($comps), 0.0);
            foreach ($lines as $l) {
                $s = $bySize[$l['variant_id']] ?? null;
                if (!$s) throw AppException::validation(['lines' => 'A size does not belong to ' . $out['name']]);
                if (!$s['metres_per_pc']) throw AppException::businessRule('Size ' . ($s['size'] ?? '') . ' has no cutting standard yet.');
                $per = $s['bom_id'] ? BomController::metresFor(['id' => $s['bom_id'], 'metres_per_pc' => $s['metres_per_pc']], $totalSets) : (float)$s['metres_per_pc'];
                $sets = $l['packs'] * $l['pack_sets'];
                $m = round($sets * $per, 3);
                $piecesBy[1] += $m;
                $parts = [];
                foreach ($comps as $no => $c) {
                    if ($no === 1) continue;
                    $cm = BomController::componentMetres($c, (int)$l['variant_id'], $totalSets);
                    if ($cm === null) throw AppException::businessRule('Size ' . ($s['size'] ?? '') . ' has no ' . $c['component'] . ' metres in the cutting standard yet.');
                    $parts[$no] = ['metres_per_set' => $cm, 'metres' => round($sets * $cm, 3)];
                    $piecesBy[$no] += $parts[$no]['metres'];
                }
                $cutLines[] = $l + ['qty_sets' => $sets, 'metres_per_set' => $per, 'metres' => $m, 'parts' => $parts];
            }
            foreach ($piecesBy as $no => $v) $piecesBy[$no] = round($v, 3);
            $piecesM = round(array_sum($piecesBy), 3);

            // Rolls: measured before (the ledger) and after (typed), so what was used is known. Each roll is matched to its fabric of the set.
            $used = [];
            $seen = [];
            foreach ($rolls as $i => $r) {
                $roll = [];
                if ($r['roll_id']) {
                    $roll = Database::fetch('SELECT * FROM fabric_rolls WHERE id = ?', [$r['roll_id']]);
                    if (!$roll) throw AppException::validation(["rolls.$i" => 'Roll not found']);
                    if ($roll['status'] === 'scrapped') throw AppException::businessRule('Roll ' . $roll['roll_no'] . ' was scrapped.');
                    $r['lot_no'] = $roll['lot_no'];
                    $vid = (int)$roll['variant_id'];
                    $r['label'] = $roll['roll_no'];
                } else {
                    $want = $r['component_no'] ?? 1;
                    $vid = (int)($comps[$want]['fabric_variant_id'] ?? 0);
                    if (!$vid) throw AppException::validation(["rolls.$i" => 'Scan the roll, or set the fabric in the cutting standard']);
                    $r['label'] = $r['lot_no'] !== '' ? 'Lot ' . $r['lot_no'] : 'loose fabric';
                }
                $no = 1;
                if ($multi) {
                    $no = 0;
                    foreach ($comps as $cn => $c) if ((int)$c['fabric_variant_id'] === $vid) { $no = $cn; break; }
                    if (!$no) throw AppException::businessRule($r['label'] . ' is ' . Stock::variant($vid)['label'] . ', which is not a fabric of this set ('
                        . implode(', ', array_map(fn($c) => $c['component'] . ': ' . $c['fabric_label'], $comps)) . ').');
                } elseif ($fabric && $vid !== $fabric) {
                    throw AppException::businessRule($r['label'] . ' is ' . Stock::variant($vid)['label'] . '; this standard is cut from ' . Stock::variant($fabric)['label'] . '.');
                }
                if ($no === 1) $fabric = $fabric ?: $vid;
                $key = $vid . '|' . $r['lot_no'];
                if (isset($seen[$key])) throw AppException::validation(["rolls.$i" => $r['label'] . ' is listed twice']);
                $seen[$key] = true;
                $before = Stock::bucket($vid, $loc, $r['lot_no'], 'on_hand');
                if ($before <= 0) throw AppException::businessRule($r['label'] . ' has no fabric at ' . $location['name'] . '.');
                if ($r['metres_left'] > $before + 0.0005) throw AppException::validation(["rolls.$i" => sprintf('%s had %s m; it cannot have %s m left', $r['label'], Stock::fmt($before), Stock::fmt($r['metres_left']))]);
                $used[] = array_merge($r, ['variant_id' => $vid, 'component_no' => $no, 'before' => $before, 'used' => round($before - $r['metres_left'], 3)]);
                $used[array_key_last($used)]['specs'] = array_intersect_key($roll, array_flip(['width_in', 'shade', 'supplier_lot']));
            }
            $usedBy = array_fill_keys(array_keys($comps) ?: [1], 0.0);
            foreach ($used as $u) $usedBy[$u['component_no']] = round(($usedBy[$u['component_no']] ?? 0) + $u['used'], 3);
            $usedM = round(array_sum($usedBy), 3);
            if ($usedM <= 0) throw AppException::validation(['rolls' => 'The metres left are what was on the rolls — nothing was used']);
            foreach ($piecesBy as $no => $need) {
                $name = $multi ? $comps[$no]['component'] . ' (' . $comps[$no]['fabric_label'] . ')' : null;
                if ($multi && $need > 0 && ($usedBy[$no] ?? 0) <= 0) {
                    throw AppException::validation(['rolls' => sprintf('The sets need %s m of %s: scan its rolls too.', Stock::fmt($need), $name)]);
                }
                // More pieces than the fabric used allows by the standard: the standard is generous; say why.
                if ($need > ($usedBy[$no] ?? 0) + 0.0005 && !$varianceNote) {
                    throw AppException::validation(['variance_note' => sprintf('The pieces need %s m%s by the standard but only %s m was used. Give a reason (the standard may be high).',
                        Stock::fmt($need), $name ? ' of ' . $name : '', Stock::fmt($usedBy[$no] ?? 0))]);
                }
            }

            // Two 1.2 m ends are not one 2.25 m length: every piece must fit on a roll that was used.
            if (!$varianceNote) {
                foreach (array_keys($piecesBy) as $no) {
                    $need = [];
                    foreach ($cutLines as $l) {
                        $per = $no === 1 ? $l['metres_per_set'] : ($l['parts'][$no]['metres_per_set'] ?? 0);
                        for ($k = 0; $k < $l['packs'] && count($need) < 5000; $k++) $need[] = round($l['pack_sets'] * $per, 3);
                    }
                    if (array_filter($used, fn($u) => $u['component_no'] === $no && $u['lot_no'] === '')) continue;   // loose cloth has no known lengths
                    $rollsLeft = array_values(array_map(fn($u) => $u['used'], array_filter($used, fn($u) => $u['component_no'] === $no)));
                    rsort($need);
                    foreach ($need as $m) {
                        // the fullest roll it still fits on
                        $at = null;
                        foreach ($rollsLeft as $k => $r) if ($r + 0.0015 >= $m && ($at === null || $r < $rollsLeft[$at])) $at = $k;
                        if ($at === null) throw AppException::validation(['variance_note' => sprintf('A length of %s m does not fit on the rolls used%s (what is left on them: %s). Check the rolls, or give the reason.', Stock::fmt($m),
                            $multi ? ' for ' . $comps[$no]['component'] : '', implode(', ', array_map(fn($r) => Stock::fmt($r) . ' m', array_slice($rollsLeft, 0, 6))))]);
                        $rollsLeft[$at] = round($rollsLeft[$at] - $m, 3);
                    }
                }
            }

            $taking = [];
            foreach ($used as $u) $taking[$u['variant_id']] = ($taking[$u['variant_id']] ?? 0) + $u['used'] + ($u['remnant_action'] === 'scrap' ? $u['metres_left'] : 0);
            ksort($taking);
            $commitments = [];
            $rates = [];
            foreach ($taking as $vid => $q) {
                WoReservations::lockStock((int)$vid, $loc);
                foreach ($used as $u) {
                    if ($u['variant_id'] !== $vid) continue;
                    $locked = (float)Database::value('SELECT on_hand FROM stock_balances WHERE variant_id = ? AND location_id = ? AND lot_no = ? FOR UPDATE', [$vid, $loc, $u['lot_no']]);
                    if (abs($locked - $u['before']) > 0.0004) {
                        throw AppException::conflict('The roll balance changed. Refresh its metres before recording this cut.');
                    }
                }
                $reserved = $woId ? WoReservations::consume($woId, (int)$vid, $loc, $q) : 0.0;
                $free = ProductionPlans::freeForPlan($planId, (int)$vid, $loc);
                if ($q > $free + 0.0004) throw AppException::businessRule('Only ' . Stock::fmt($free) . ' m of ' . Stock::variant((int)$vid)['label'] . ' is unallocated here. Fabric held for a school job card or issued to a work card cannot be cut again.');
                $hold = $planId ? Database::fetch('SELECT plan_fabric_id, metres FROM plan_fabric_holds
                    WHERE plan_id = ? AND fabric_variant_id = ? AND location_id = ? FOR UPDATE', [$planId, $vid, $loc]) : null;
                $held = $hold ? min((float)$hold['metres'], max(0, $q - $reserved)) : 0.0;
                if ($held > 0) {
                    Database::execute('UPDATE plan_fabric_holds SET metres = metres - ? WHERE plan_fabric_id = ? AND location_id = ?', [$held, $hold['plan_fabric_id'], $loc]);
                    Database::execute('DELETE FROM plan_fabric_holds WHERE plan_fabric_id = ? AND location_id = ? AND metres <= 0', [$hold['plan_fabric_id'], $loc]);
                }
                $commitments[$vid] = ['plan_fabric_id' => $hold['plan_fabric_id'] ?? null, 'plan_metres' => $held, 'reserved_metres' => $reserved];
                $rates[$vid] = Valuation::bookUnitCost((int)$vid, $date);
            }
            $cutNo = Sequence::next('cut_order');
            $uid = (int)$request->user['user_id'];
            // Too short for even the smallest size is wastage, whatever the general limit says.
            $minUsable = self::minUsable($std);
            $cutId = Database::insert('cut_orders', [
                'cut_no' => $cutNo, 'location_id' => $loc, 'school_id' => $school, 'fabric_variant_id' => $fabric, 'output_item_id' => $item,
                'purpose' => $purpose, 'wo_id' => $woId, 'plan_mode' => $planMode, 'cut_date' => $date, 'status' => 'posted',
                'pattern_id' => $pattern, 'cutter_id' => $cutter,
                'pieces_sets' => $totalSets, 'variance_note' => $varianceNote, 'notes' => $notes, 'created_by' => $uid,
            ]);
            foreach ($commitments as $vid => $commitment) {
                if ($commitment['plan_metres'] > 0 || $commitment['reserved_metres'] > 0) {
                    Database::insert('cut_fabric_commitments', ['cut_id' => $cutId, 'variant_id' => $vid] + $commitment);
                }
            }

            // Spread each fabric's pieces' metres over its rolls in order; the rest of each roll's use is wastage.
            $toPlace = [];
            foreach ($usedBy as $no => $u) $toPlace[$no] = min($piecesBy[$no] ?? 0.0, $u);
            $tot = ['before' => 0.0, 'pieces' => 0.0, 'waste' => 0.0, 'remnant' => 0.0, 'scrap' => 0.0];
            $componentCosts = [];
            foreach ($used as $u) {
                $no = $u['component_no'];
                $pieces = round(min($u['used'], $toPlace[$no]), 3);
                $toPlace[$no] = round($toPlace[$no] - $pieces, 3);
                $waste = round($u['used'] - $pieces, 3);
                $scrap = $u['remnant_action'] === 'scrap' ? (float)$u['metres_left'] : 0.0;
                $rate = $rates[$u['variant_id']];
                if ($u['used'] + $scrap > 0) {
                    $componentCosts[$no][] = $rate === null ? null : ($u['used'] + $scrap) * $rate;
                }
                $crId = Database::insert('cut_order_rolls', [
                    'cut_id' => $cutId, 'roll_id' => $u['roll_id'], 'variant_id' => $u['variant_id'], 'component_no' => $no, 'lot_no' => $u['lot_no'],
                    'metres_before' => $u['before'], 'metres_left' => $u['metres_left'],
                    'metres_pieces' => $pieces, 'metres_wastage' => $waste, 'remnant_action' => $u['remnant_action'], 'input_unit_cost' => $rate,
                ] + $u['specs']);
                if ($pieces > 0) Stock::move($u['variant_id'], $loc, $u['lot_no'], -$pieces, 'cut_consume', 'cut_order', $cutId, $crId, $uid, 'on_hand', "Cut into pieces ($cutNo)", $rate);
                if ($waste > 0) Stock::move($u['variant_id'], $loc, $u['lot_no'], -$waste, 'cut_waste', 'cut_order', $cutId, $crId, $uid, 'on_hand', "Cutting waste ($cutNo)", $rate);
                if ($scrap > 0) {
                    Stock::move($u['variant_id'], $loc, $u['lot_no'], -$scrap, 'remnant_scrap', 'cut_order', $cutId, $crId, $uid, 'on_hand',
                        ($scrap + 1e-9 >= $minUsable ? 'Remnant scrapped' : 'End too short to use') . " ($cutNo)", $rate);
                    if ($u['roll_id'] && Stock::bucket($u['variant_id'], $loc, $u['lot_no'], 'on_hand') <= 0
                        && (float)Database::value('SELECT COALESCE(SUM(on_hand),0) FROM stock_balances WHERE variant_id = ? AND lot_no = ?', [$u['variant_id'], $u['lot_no']]) <= 0) {
                        Database::execute("UPDATE fabric_rolls SET status = 'scrapped' WHERE id = ?", [$u['roll_id']]);
                    }
                }
                $tot['before'] += $u['before'];
                $tot['pieces'] += $pieces;
                $tot['waste'] += $waste;
                $tot['scrap'] += $scrap;
                if ($u['remnant_action'] === 'keep') $tot['remnant'] += (float)$u['metres_left'];
            }
            // The sets come in once, whatever number of fabrics they took.
            $issuedCutLines = [];
            foreach ($cutLines as $l) {
                $amount = 0.0;
                foreach ($componentCosts as $no => $costs) {
                    if (in_array(null, $costs, true)) { $amount = null; break; }
                    $metres = $no === 1 ? $l['metres'] : $l['parts'][$no]['metres'];
                    $amount += array_sum($costs) * ($piecesBy[$no] > 0 ? $metres / $piecesBy[$no] : $l['qty_sets'] / $totalSets);
                }
                $unitCost = $amount === null ? null : round($amount / $l['qty_sets'], 4);
                $lid = Database::insert('cut_order_lines', [
                    'cut_id' => $cutId, 'variant_id' => $l['variant_id'], 'pack_sets' => $l['pack_sets'], 'packs' => $l['packs'],
                    'qty_sets' => $l['qty_sets'], 'metres_per_set' => $l['metres_per_set'], 'metres' => $l['metres'], 'unit_cost' => $unitCost,
                ]);
                foreach ($l['parts'] as $no => $p) {
                    Database::insert('cut_order_parts', ['cut_id' => $cutId, 'cut_line_id' => $lid, 'component_no' => $no, 'component' => $comps[$no]['component'],
                        'fabric_variant_id' => (int)$comps[$no]['fabric_variant_id'], 'metres_per_set' => $p['metres_per_set'], 'metres' => $p['metres']]);
                }
                Stock::move($l['variant_id'], $loc, '', $l['qty_sets'], 'cut_output', 'cut_order', $cutId, $lid, $uid, 'on_hand', "Cut from fabric ($cutNo)", $unitCost);
                $issuedCutLines[] = ['variant_id' => (int)$l['variant_id'], 'sets' => (float)$l['qty_sets'], 'rate' => $unitCost];
            }
            $issuedMsg = '';
            if ($wo && $issuedCutLines) {
                $woSizes = Database::fetchColumn('SELECT v.size FROM work_order_lines wl JOIN item_variants v ON v.id = wl.variant_id WHERE wl.wo_id = ?', [(int)$wo['id']]);
                foreach ($issuedCutLines as $il) {
                    $sv = Stock::variant($il['variant_id']);
                    if (!in_array($sv['size'], $woSizes, true)) {
                        throw AppException::validation(['lines' => $sv['label'] . ' is not a size planned on work card ' . $wo['wo_no']]);
                    }
                }
                $issuedMsg = ' · ' . WorkOrderController::issueCutSetsFromCut($request, $wo, $cutId, $cutNo, $loc, $date, $issuedCutLines);
            }
            Database::update('cut_orders', [
                'metres_before' => round($tot['before'], 3), 'metres_pieces' => round($tot['pieces'], 3), 'metres_wastage' => round($tot['waste'], 3),
                'metres_remnant' => round($tot['remnant'], 3), 'metres_scrapped' => round($tot['scrap'], 3),
            ], ['id' => $cutId]);
            Audit::log($request, 'cut_posted', 'cut_orders', $cutId, null, ['cut_no' => $cutNo, 'sets' => $totalSets, 'pieces_m' => $tot['pieces'], 'wastage_m' => $tot['waste'], 'wo_id' => $woId]);
            return [self::load($cutId), sprintf('%s posted: %s cut, %s m waste%s', $cutNo, Stock::many((float)$totalSets, 'set'), Stock::fmt($tot['waste']), $issuedMsg), 201];
        }, true);
    }

    /**
     * POST /cut-orders/{id}/cancel { reason } — a cut entered by mistake, undone while its pieces are
     * still at the location: pieces out, fabric (pieces + wastage + any scrapped end) back on the rolls.
     */
    public function cancel(Request $request): void
    {
        $id = (int)$request->param('id');
        $in = new Input($request->body());
        $reason = $in->str('reason', true, 255, 'Reason');
        $in->done();
        Idempotency::run($request, 'cut_orders.cancel', function () use ($request, $id, $reason) {
            $c = Database::fetch('SELECT * FROM cut_orders WHERE id = ? FOR UPDATE', [$id]);
            if (!$c) throw AppException::notFound('Cut order');
            Scope::assert($request, (int)$c['location_id']);
            if ($c['status'] !== 'posted') throw AppException::invalidState('This cut is already cancelled.');
            $uid = (int)$request->user['user_id'];
            $loc = (int)$c['location_id'];
            $note = 'Cancelled ' . $c['cut_no'] . ': ' . $reason;
            $wo = $c['wo_id'] ? Database::fetch('SELECT * FROM work_orders WHERE id = ? FOR UPDATE', [(int)$c['wo_id']]) : null;
            if ($wo) {
                WorkOrderController::reverseCutSetsFromCut($request, $wo, $id, (string)$c['cut_no'], $note);
            }
            foreach (Database::fetchAll('SELECT * FROM cut_order_lines WHERE cut_id = ?', [$id]) as $l) {
                Stock::move((int)$l['variant_id'], $loc, '', -(float)$l['qty_sets'], 'cut_output', 'cut_order', $id, (int)$l['id'], $uid, 'on_hand', $note,
                    $l['unit_cost'] === null ? null : (float)$l['unit_cost']);
            }
            foreach (Database::fetchAll('SELECT * FROM cut_order_rolls WHERE cut_id = ?', [$id]) as $r) {
                $vid = (int)($r['variant_id'] ?? $c['fabric_variant_id']);
                $rate = $r['input_unit_cost'] === null ? null : (float)$r['input_unit_cost'];
                if ((float)$r['metres_pieces'] > 0) Stock::move($vid, $loc, $r['lot_no'], (float)$r['metres_pieces'], 'cut_consume', 'cut_order', $id, (int)$r['id'], $uid, 'on_hand', $note, $rate);
                if ((float)$r['metres_wastage'] > 0) Stock::move($vid, $loc, $r['lot_no'], (float)$r['metres_wastage'], 'cut_waste', 'cut_order', $id, (int)$r['id'], $uid, 'on_hand', $note, $rate);
                if ($r['remnant_action'] === 'scrap' && (float)$r['metres_left'] > 0) {
                    Stock::move($vid, $loc, $r['lot_no'], (float)$r['metres_left'], 'remnant_scrap', 'cut_order', $id, (int)$r['id'], $uid, 'on_hand', $note, $rate);
                    if ($r['roll_id']) Database::execute("UPDATE fabric_rolls SET status = 'in_stock' WHERE id = ? AND status = 'scrapped'", [(int)$r['roll_id']]);
                }
            }
            if ($wo) {
                foreach (Database::fetchAll('SELECT * FROM cut_fabric_commitments WHERE cut_id = ? ORDER BY variant_id', [$id]) as $commitment) {
                    $vid = (int)$commitment['variant_id'];
                    if ((float)$commitment['reserved_metres'] > 0 && in_array($wo['status'], ['released','fabric_issued','in_progress','part_received'], true)) {
                        WoReservations::reserve((int)$wo['id'], $vid, $loc, 'fabric', (float)$commitment['reserved_metres'], $wo['plan_id'] ? (int)$wo['plan_id'] : null);
                        Database::execute('UPDATE wo_reservations SET qty = qty - ? WHERE wo_id = ? AND variant_id = ? AND location_id = ?',
                            [$commitment['reserved_metres'], $wo['id'], $vid, $loc]);
                    }
                    if ((float)$commitment['plan_metres'] > 0 && Database::value(
                        "SELECT 1 FROM plan_fabrics f JOIN school_production_plans p ON p.id = f.plan_id
                          WHERE f.id = ? AND p.status NOT IN ('closed', 'cancelled')", [$commitment['plan_fabric_id']]
                    )) {
                        Database::execute('INSERT INTO plan_fabric_holds (plan_id, plan_fabric_id, fabric_variant_id, location_id, metres)
                            VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE metres = metres + VALUES(metres)',
                            [$wo['plan_id'], $commitment['plan_fabric_id'], $vid, $loc, $commitment['plan_metres']]);
                    }
                }
            }
            Database::update('cut_orders', ['status' => 'cancelled', 'notes' => trim(($c['notes'] ? $c['notes'] . ' · ' : '') . $note)], ['id' => $id]);
            Audit::log($request, 'cut_cancelled', 'cut_orders', $id, null, ['reason' => $reason]);
            return [self::load($id), $c['cut_no'] . ' cancelled', 200];
        }, true);
    }

    public static function load(int $id): array
    {
        $c = Database::fetch(
            'SELECT c.*, l.name AS location_name, l.type AS location_type, i.name AS output_name, i.sku AS output_sku, s.name AS school_name, w.wo_no,
                    fi.name AS fabric_name, fv.variant_sku AS fabric_sku, u.name AS created_by_name, st.name AS cutter_name, p.name AS pattern_name
               FROM cut_orders c JOIN locations l ON l.id = c.location_id JOIN items i ON i.id = c.output_item_id
               JOIN item_variants fv ON fv.id = c.fabric_variant_id JOIN items fi ON fi.id = fv.item_id
               LEFT JOIN schools s ON s.id = c.school_id LEFT JOIN work_orders w ON w.id = c.wo_id LEFT JOIN users u ON u.user_id = c.created_by
               LEFT JOIN staff st ON st.id = c.cutter_id LEFT JOIN patterns p ON p.id = c.pattern_id
              WHERE c.id = ?', [$id]);
        if (!$c) throw AppException::notFound('Cut order');
        $c = self::cast([$c])[0];
        $c['rolls'] = Cast::rows(Database::fetchAll(
            'SELECT cr.*, r.roll_no, r.barcode, ' . Stock::LABEL_SQL . ' AS fabric_label FROM cut_order_rolls cr LEFT JOIN fabric_rolls r ON r.id = cr.roll_id
               LEFT JOIN item_variants v ON v.id = COALESCE(cr.variant_id, ?) LEFT JOIN items i ON i.id = v.item_id WHERE cr.cut_id = ? ORDER BY cr.component_no, cr.id', [(int)$c['fabric_variant_id'], $id]),
            ['metres_before', 'metres_left', 'metres_pieces', 'metres_wastage', 'width_in', 'input_unit_cost'], [], ['roll_id', 'variant_id', 'component_no']);
        // Each fabric of the set: what its pieces took and what was wasted (brief v2 I1).
        $c['parts'] = Cast::rows(Database::fetchAll(
            'SELECT p.*, v.size FROM cut_order_parts p JOIN cut_order_lines cl ON cl.id = p.cut_line_id JOIN item_variants v ON v.id = cl.variant_id WHERE p.cut_id = ? ORDER BY p.component_no, v.sort_order', [$id]),
            ['metres_per_set', 'metres'], [], ['cut_line_id', 'component_no', 'fabric_variant_id']);
        $byComp = [];
        foreach ($c['rolls'] as $r) {
            $no = $r['component_no'] ?? 1;
            $byComp[$no] ??= ['component_no' => $no, 'component' => null, 'fabric_label' => $r['fabric_label'], 'rolls' => 0, 'metres_pieces' => 0.0, 'metres_wastage' => 0.0, 'metres_left' => 0.0];
            $byComp[$no]['rolls']++;
            $byComp[$no]['metres_pieces'] = round($byComp[$no]['metres_pieces'] + $r['metres_pieces'], 3);
            $byComp[$no]['metres_wastage'] = round($byComp[$no]['metres_wastage'] + $r['metres_wastage'], 3);
            $byComp[$no]['metres_left'] = round($byComp[$no]['metres_left'] + $r['metres_left'], 3);
        }
        foreach ($c['parts'] as $p) if (isset($byComp[$p['component_no']])) $byComp[$p['component_no']]['component'] = $p['component'];
        ksort($byComp);
        $c['components'] = array_values($byComp);
        $c['lines'] = Cast::rows(Database::fetchAll(
            'SELECT cl.*, v.size, v.variant_sku, v.barcode FROM cut_order_lines cl JOIN item_variants v ON v.id = cl.variant_id WHERE cl.cut_id = ? ORDER BY v.sort_order, v.id', [$id]),
            ['qty_sets', 'metres_per_set', 'metres', 'unit_cost'], [], ['variant_id', 'pack_sets', 'packs']);
        return $c;
    }

    private static function cast(array $rows): array
    {
        foreach ($rows as &$r) {
            $used = (float)$r['metres_before'] - (float)$r['metres_remnant'];
            $r['metres_used'] = round($used, 3);
            $r['wastage_pct'] = $used > 0 ? round(((float)$r['metres_wastage'] + (float)$r['metres_scrapped']) / $used * 100, 1) : 0.0;
        }
        unset($r);
        return Cast::rows($rows, ['pieces_sets', 'metres_before', 'metres_pieces', 'metres_wastage', 'metres_remnant', 'metres_scrapped', 'metres_used', 'wastage_pct'], [],
            ['location_id', 'school_id', 'fabric_variant_id', 'output_item_id', 'wo_id', 'roll_count', 'pattern_id', 'cutter_id']);
    }
}
