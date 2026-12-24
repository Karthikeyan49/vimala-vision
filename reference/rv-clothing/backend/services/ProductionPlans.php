<?php
declare(strict_types=1);

/**
 * School production planning (docs/SCHOOL-PRODUCTION-PLAN.md): the calculation behind a plan.
 *
 *   §4.1 quota      strength of each class group × the formula, with last season's sales split over the sizes
 *   §4.2 stock      available finished stock at the plan's locations (less what other plans counted) → to make, surplus
 *   §4.3 fabric     to make × the pattern's metres for the size (or size group); wastage added unless already included
 *   §4.4 purchase   fabric in hand held for the plan, open POs counted, the rest purchased (POs made on approval)
 *   §4.5 release    job cards in stages from the fabric (and trims) in hand: reserved, never allocated twice
 *
 * A plan is "in force" from its first approval (revision > 0) until it is closed or cancelled; only plans in force
 * hold stock and fabric against other plans. While a revision is prepared the approved figures stay in force.
 */
final class ProductionPlans
{
    /** Plans that hold stock and fabric against other plans. */
    public const IN_FORCE = "p.revision > 0 AND p.status NOT IN ('closed','cancelled')";
    private const OPEN_PO = "('draft','pending_approval','ordered','part_received')";

    // ── Loading ────────────────────────────────────────────────────────────

    public static function plan(int $id, bool $lock = false): array
    {
        $p = Database::fetch('SELECT * FROM school_production_plans WHERE id = ?' . ($lock ? ' FOR UPDATE' : ''), [$id]);
        if (!$p) throw AppException::notFound('School job card');
        return $p;
    }

    /** The lines in working order: pattern priority, pattern, class group, size. */
    public static function lines(int $planId, bool $lock = false): array
    {
        return Database::fetchAll(
            'SELECT l.*, pp.priority, pp.sets, g.sort AS group_sort, g.label AS group_label, v.size, v.sort_order AS size_sort, pt.code AS pattern_code, pt.name AS pattern_name
               FROM plan_lines l LEFT JOIN plan_patterns pp ON pp.plan_id = l.plan_id AND pp.pattern_id = l.pattern_id
               LEFT JOIN pattern_groups g ON g.id = l.group_id JOIN item_variants v ON v.id = l.variant_id JOIN patterns pt ON pt.id = l.pattern_id
              WHERE l.plan_id = ? ORDER BY COALESCE(pp.priority, 999), l.pattern_id, COALESCE(g.sort, 999), l.group_id, v.sort_order, v.id' . ($lock ? ' FOR UPDATE' : ''),
            [$planId]
        );
    }

    /** Where the plan counts finished stock: the locations it names, else every active warehouse. @return int[] */
    public static function stockLocations(array $plan): array
    {
        $ids = array_values(array_filter(array_map('intval', explode(',', (string)($plan['stock_location_ids'] ?? '')))));
        return $ids ?: self::warehouses();
    }

    /**
     * Pieces sent from the plan's counted places to other shops, stalls and stores since the card was made (less what came
     * back), at most what is still there or on the way. Sending the school's shirts to a shop does not lose them; stock that
     * was already lying at a place the card does not count stays out.
     * @return array<int,float> location id => pieces
     */
    public static function movedOut(array $plan, int $variantId): array
    {
        $locs = self::stockLocations($plan);
        if (!$locs) return [];
        $ph = Database::placeholders($locs);
        $since = (string)$plan['created_at'];
        $out = [];
        foreach (Database::fetchAll(
            "SELECT x.loc, SUM(x.q) AS q FROM (
                SELECT t.to_location_id AS loc, l.dispatched_qty AS q FROM stock_transfer_lines l JOIN stock_transfers t ON t.id = l.transfer_id
                 WHERE l.variant_id = ? AND t.from_location_id IN ($ph) AND t.to_location_id NOT IN ($ph) AND t.dispatched_at >= ?
                UNION ALL
                SELECT t.from_location_id, -l.dispatched_qty FROM stock_transfer_lines l JOIN stock_transfers t ON t.id = l.transfer_id
                 WHERE l.variant_id = ? AND t.to_location_id IN ($ph) AND t.from_location_id NOT IN ($ph) AND t.dispatched_at >= ?) x
              GROUP BY x.loc HAVING q > 0",
            array_merge([$variantId], $locs, $locs, [$since, $variantId], $locs, $locs, [$since])
        ) as $r) {
            $loc = (int)$r['loc'];
            $there = self::stockBucketsByLocation($variantId, [$loc])[$loc];
            $q = min((float)$r['q'], round($there['ready'] + $there['preparation'], 3));
            if ($q > 0) $out[$loc] = $q;
        }
        return $out;
    }

    /** Buckets of a garment where the plan counts it: its places in full, elsewhere only what was sent there from them. */
    public static function countedBuckets(array $plan, int $variantId): array
    {
        $out = self::stockBucketsByLocation($variantId, self::stockLocations($plan));
        foreach (self::movedOut($plan, $variantId) as $loc => $q) {
            $b = self::stockBucketsByLocation($variantId, [$loc])[$loc];
            $ready = min($b['ready'], $q);
            $out[$loc] = ['ready' => $ready, 'preparation' => min($b['preparation'], round($q - $ready, 3)), 'quarantine' => 0.0];
        }
        // Shirts sent out for a logo or ironing come back: they are still the school's.
        foreach (self::sentForWork($plan, $variantId) as $w) {
            $out[$w['unit_id']] ??= ['ready' => 0.0, 'preparation' => 0.0, 'quarantine' => 0.0];
            $out[$w['unit_id']]['ready'] = round($out[$w['unit_id']]['ready'] + $w['qty'], 3);
        }
        return $out;
    }

    /** Finished pieces from the card's places that are at a unit for more work (logo, ironing). @return list<array{unit_id:int, unit:string, wo_no:string, wo_id:int, qty:float}> */
    public static function sentForWork(array $plan, int $variantId): array
    {
        $locs = self::stockLocations($plan);
        if (!$locs) return [];
        $out = [];
        foreach (Database::fetchAll("SELECT DISTINCT w.id, w.wo_no, w.unit_location_id, l.name FROM work_orders w JOIN wo_issues i ON i.wo_id = w.id AND i.kind = 'goods' AND i.variant_id = ? JOIN locations l ON l.id = w.unit_location_id
            WHERE w.status NOT IN ('closed','cancelled','draft') AND w.fabric_source_location_id IN (" . Database::placeholders($locs) . ')', array_merge([$variantId], $locs)) as $w) {
            $q = round(array_sum(array_column(WoReservations::materialLots((int)$w['id'], $variantId, (int)$w['unit_location_id']), 'qty')), 3);
            if ($q > 0) $out[] = ['unit_id' => (int)$w['unit_location_id'], 'unit' => $w['name'], 'wo_no' => $w['wo_no'], 'wo_id' => (int)$w['id'], 'qty' => $q];
        }
        return $out;
    }

    /** From when a sale to the school is for this card's season: the card's own date, else 1 February before the season. */
    public static function salesFrom(array $plan): ?string
    {
        if (!empty($plan['sales_from'])) return (string)$plan['sales_from'];
        $range = self::seasonRange((string)$plan['season']);
        return $range ? substr($range[0], 0, 4) . '-02-01' : null;
    }

    /**
     * Pieces of each size this school already has, or has kept for it, for the card's season: counter bills and orders,
     * less returns. They have met part of the need.
     * @return array<int,float>
     */
    public static function servedByVariant(array $plan, array $variantIds): array
    {
        $from = self::salesFrom($plan);
        if (!$variantIds || !$from) return [];
        $school = (int)$plan['school_id'];
        $to = self::seasonRange((string)$plan['season'])[1] ?? '9999-12-31';
        // Where the next season's card starts counting, this one stops: a shirt sold in March is for one season only.
        foreach (Database::fetchAll("SELECT * FROM school_production_plans WHERE school_id = ? AND id <> ? AND status <> 'cancelled' AND season > ?", [$school, (int)$plan['id'], (string)$plan['season']]) as $next) {
            $start = self::salesFrom($next);
            if ($start && $start > $from && $start <= $to) $to = date('Y-m-d', strtotime($start . ' -1 day'));
        }
        $ph = Database::placeholders($variantIds);
        $out = [];
        $add = function (array $rows) use (&$out): void {
            foreach ($rows as $r) $out[(int)$r['variant_id']] = round(($out[(int)$r['variant_id']] ?? 0) + (float)$r['q'], 3);
        };
        $add(Database::fetchAll(
            'SELECT pl.variant_id, SUM(pl.qty - pl.returned_qty) AS q FROM pos_bill_lines pl JOIN pos_bills b ON b.id = pl.bill_id
               JOIN item_variants v ON v.id = pl.variant_id JOIN items it ON it.id = v.item_id' . PosSchool::eventJoin() . "
              WHERE pl.variant_id IN ($ph) AND b.status <> 'void' AND b.billed_at >= ? AND b.billed_at < ? + INTERVAL 1 DAY AND " . PosSchool::SCHOOL . ' = ?
              GROUP BY pl.variant_id',
            array_merge($variantIds, [$from, $to, $school])
        ));
        $add(Database::fetchAll(
            "SELECT sl.variant_id, SUM(IF(sl.fit_type = 'standard', sl.dispatched_qty - sl.returned_qty + sl.reserved_qty, sl.qty - sl.returned_qty)) AS q FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id
              WHERE sl.variant_id IN ($ph) AND so.school_id = ? AND so.status NOT IN ('draft','pending_approval','cancelled')
                AND COALESCE(so.required_date, so.order_date) BETWEEN ? AND ? GROUP BY sl.variant_id",
            array_merge($variantIds, [$school, $from, $to])
        ));
        return array_filter($out, fn($q) => $q > 0);
    }

    /** @return int[] active warehouses that hold stock, in id order */
    public static function warehouses(): array
    {
        return array_map('intval', Database::fetchColumn("SELECT id FROM locations WHERE type = 'warehouse' AND tracks_stock = 1 AND is_active = 1 ORDER BY id"));
    }

    /** @return int[] where fabric in hand is counted for a plan: the warehouses, then the units that keep spare fabric. */
    public static function fabricPlaces(): array
    {
        return array_merge(self::warehouses(), array_map('intval', Database::fetchColumn("SELECT id FROM locations WHERE type = 'unit' AND tracks_stock = 1 AND is_active = 1 ORDER BY id")));
    }

    // ── §4.1 Quota ─────────────────────────────────────────────────────────

    /**
     * Normalise season spellings everywhere they are saved or queried:
     * "2027–2028", "2027-2028", "27-28", "2027/28" → "2027-28".
     * Leaves non-year labels ("Annual") and malformed strings ("2026-2", "abc") untouched so validators catch them.
     */
    public static function normaliseSeason(?string $season): ?string
    {
        if ($season === null) return null;
        $s = trim((string)preg_replace('/\s+/', ' ', $season));
        if ($s === '') return '';
        $clean = (string)preg_replace('/\s*[-–—\/]\s*/u', '-', $s);
        if (preg_match('/^(\d{4})-(\d{2}|\d{4})$/', $clean, $m)) {
            $y = (int)$m[1];
            if ($y >= 1900 && $y <= 2199) {
                $expected = strlen($m[2]) === 2 ? ($y + 1) % 100 : $y + 1;
                if ((int)$m[2] === $expected) {
                    return sprintf('%04d-%02d', $y, ($y + 1) % 100);
                }
            }
            return $s;
        }
        if (preg_match('/^(\d{2})-(\d{2})$/', $clean, $m)) {
            $a = (int)$m[1];
            $b = (int)$m[2];
            if ($b === ($a + 1) % 100) {
                $y = 2000 + $a;
                return sprintf('%04d-%02d', $y, ($y + 1) % 100);
            }
            return $s;
        }
        return $s;
    }

    /**
     * Shared Apr–Mar date bounds [from, to] (1 April YYYY → 31 March YYYY+1) for a season label
     * ("2027-28", "2027–2028", "27-28", or "2027"). Null when the label is not a recognised season.
     * @return ?array{0:string, 1:string}
     */
    public static function seasonRange(string $season): ?array
    {
        $s = (string)self::normaliseSeason($season);
        if (preg_match('/^(\d{4})-(\d{2})$/', $s, $m)) {
            $y = (int)$m[1];
            if ($y < 1900 || $y > 2199 || (int)$m[2] !== ($y + 1) % 100) return null;
            return [sprintf('%04d-04-01', $y), sprintf('%04d-03-31', $y + 1)];
        }
        if (preg_match('/^(\d{4})$/', $s, $m)) {
            $y = (int)$m[1];
            if ($y < 1900 || $y > 2199) return null;
            return [sprintf('%04d-04-01', $y), sprintf('%04d-03-31', $y + 1)];
        }
        return null;
    }

    /** Last season of a season label: "2027-28" → "2026-27", "2027" → "2026"; null when it cannot tell. */
    public static function previousSeason(string $season): ?string
    {
        $s = (string)self::normaliseSeason($season);
        if (preg_match('/^(\d{4})-(\d{2})$/', $s, $m)) {
            $a = (int)$m[1] - 1;
            return sprintf('%04d-%02d', $a, ($a + 1) % 100);
        }
        if (preg_match('/^(\d{4})$/', $s, $m)) return (string)((int)$m[1] - 1);
        return null;
    }

    /** This system's sales counted as "last year" for a season: the previous Apr–Mar season window. */
    public static function historyWindow(string $season): array
    {
        $prev = self::previousSeason($season);
        if ($prev !== null) {
            $range = self::seasonRange($prev);
            if ($range !== null) return $range;
        }
        return [date('Y-m-d', strtotime('-365 days')), date('Y-m-d', strtotime('-1 day'))];
    }

    // ── Wearer, uniform list, generic patterns (SJ-1, SJ-3, A1-4) ──────────

    /** The single gender a garment's wearer forces ('boys' or 'girls'), or null if unisex / unset. */
    public static function wearerGender(?string $wearer): ?string
    {
        if ($wearer === 'boys' || $wearer === 'men') return 'boys';
        if ($wearer === 'girls' || $wearer === 'women') return 'girls';
        return null;
    }

    /** Default group/uniform gender for a garment's wearer. */
    public static function defaultGenderForWearer(?string $wearer): string
    {
        return self::wearerGender($wearer) ?? 'both';
    }

    /**
     * Intersect a class group's gender with the garment's wearer.
     * @return array{effective: ?string, clamped: bool, note: ?string}
     */
    public static function intersectGender(string $groupGender, ?string $wearer): array
    {
        $w = self::wearerGender($wearer);
        if ($w === null) {
            return ['effective' => $groupGender, 'clamped' => false, 'note' => null];
        }
        $label = $w === 'boys' ? "boys only: boys' garment" : "girls only: girls' garment";
        if ($groupGender === $w) {
            return ['effective' => $w, 'clamped' => false, 'note' => $label];
        }
        if ($groupGender === 'both') {
            return ['effective' => $w, 'clamped' => true, 'note' => $label];
        }
        return ['effective' => null, 'clamped' => true, 'note' => $label];
    }

    private static function seasonYear(string $season): ?int
    {
        return preg_match('/^(\d{4})/', trim($season), $m) ? (int)$m[1] : null;
    }

    /** True when $lineSeason is at or before $planningSeason (or null/empty = always). */
    public static function seasonApplies(?string $lineSeason, string $planningSeason): bool
    {
        $ls = trim((string)$lineSeason);
        if ($ls === '') return true;
        $ps = trim($planningSeason);
        if ($ps === '') return true;
        $ly = self::seasonYear($ls);
        $py = self::seasonYear($ps);
        if ($ly !== null && $py !== null) return $ly <= $py;
        return strcmp($ls, $ps) <= 0;
    }

    /**
     * The school's active uniform list effective for $planningSeason: newest row per item with
     * season <= $planningSeason, or season NULL (always). Legacy class_range text is read via ClassLabels.
     */
    public static function schoolUniformForSeason(int $schoolId, string $planningSeason): array
    {
        return array_values(array_filter(self::uniformWithEnded($schoolId, $planningSeason), fn($u) => !$u['ended']));
    }

    /** As schoolUniformForSeason, with the garments the school no longer wears ('ended'), so the plan can leave them out. */
    private static function uniformWithEnded(int $schoolId, string $planningSeason): array
    {
        $rows = Database::fetchAll(
            "SELECT si.*, i.name AS item_name, i.sku AS item_sku, i.item_type, i.sourcing, i.wearer AS item_wearer,
                    i.school_id AS item_school_id, i.class_range AS item_class_range
               FROM school_items si
               JOIN items i ON i.id = si.item_id
              WHERE si.school_id = ? AND si.is_active = 1 AND i.is_active = 1
              ORDER BY si.id",
            [$schoolId]
        );
        $chosen = [];
        foreach ($rows as $r) {
            $ls = $r['season'] !== null && trim((string)$r['season']) !== '' ? trim((string)$r['season']) : null;
            if (!self::seasonApplies($ls, $planningSeason)) continue;
            $iid = (int)$r['item_id'];
            if (!isset($chosen[$iid])) {
                $chosen[$iid] = $r;
                continue;
            }
            $prevSeason = $chosen[$iid]['season'] !== null && trim((string)$chosen[$iid]['season']) !== '' ? trim((string)$chosen[$iid]['season']) : null;
            if ($ls !== null && ($prevSeason === null || !self::seasonApplies($ls, $prevSeason) || $ls === $prevSeason)) {
                // Newer dated season <= planningSeason wins over NULL or older season.
                if ($prevSeason === null || self::seasonYear($ls) > self::seasonYear($prevSeason) || (self::seasonYear($ls) === self::seasonYear($prevSeason) && (int)$r['id'] > (int)$chosen[$iid]['id'])) {
                    $chosen[$iid] = $r;
                }
            }
        }
        $out = [];
        foreach ($chosen as $r) {
            $classes = SchoolController::parseClasses($r['classes'] ?? null, $r['class_range'] ?? null);
            $rawGender = SchoolController::parseGender($r['gender'] ?? null, $r['gender_fit'] ?? null, $r['item_wearer'] ?? null);
            $effGender = self::intersectGender($rawGender, $r['item_wearer'] ?? null)['effective'] ?? $rawGender;
            $out[] = [
                'id' => (int)$r['id'],
                'school_id' => $schoolId,
                'item_id' => (int)$r['item_id'],
                'item_name' => (string)$r['item_name'],
                'item_sku' => (string)$r['item_sku'],
                'item_type' => (string)$r['item_type'],
                'item_wearer' => $r['item_wearer'] !== null ? (string)$r['item_wearer'] : null,
                'classes' => $classes,
                'classes_text' => $classes ? ClassLabels::text($classes) : ($r['class_range'] ?? null),
                'gender' => $effGender,
                'sets_per_student' => $r['sets_per_student'] !== null ? (float)$r['sets_per_student'] : 1.0,
                'buy_pct' => (float)$r['buy_pct'],
                'bought' => $r['sourcing'] === 'purchased',
                'last_season' => $r['last_season'],
                'ended' => $r['last_season'] !== null && !self::seasonApplies($planningSeason, (string)$r['last_season']),
                'season' => $r['season'] !== null && trim((string)$r['season']) !== '' ? trim((string)$r['season']) : null,
                'season_label' => $r['season'] !== null && trim((string)$r['season']) !== '' ? 'used from ' . trim((string)$r['season']) : 'Always',
            ];
        }
        return $out;
    }

    /**
     * Active patterns applicable to a school (A1-4): the school's own active patterns PLUS generic patterns
     * (school_id IS NULL) whose garment is on the school's uniform list or belongs to the school (items.school_id),
     * when the school has no school-specific active pattern for that garment.
     */
    public static function applicableSchoolPatterns(int $schoolId, ?string $season = null): array
    {
        $own = Database::fetchAll(
            'SELECT p.id, p.code, p.name, p.item_id, p.school_id, p.fabric_variant_id, p.sets_per_student, p.priority,
                    i.name AS item_name, i.wearer AS item_wearer, i.class_range AS item_class_range,
                    (SELECT COUNT(*) FROM pattern_groups g WHERE g.pattern_id = p.id) AS groups_count,
                    (SELECT COUNT(*) FROM pattern_sizes ps WHERE ps.pattern_id = p.id) AS sizes_count,
                    (SELECT COUNT(*) FROM pattern_group_sizes gs JOIN pattern_groups g ON g.id = gs.group_id WHERE g.pattern_id = p.id) AS group_sizes_count
               FROM patterns p
               JOIN items i ON i.id = p.item_id
              WHERE p.school_id = ? AND p.is_active = 1
              ORDER BY p.priority, p.id',
            [$schoolId]
        );
        $ownItemIds = [];
        foreach ($own as $r) $ownItemIds[(int)$r['item_id']] = true;

        $uniformItemIds = [];
        if ($season !== null && trim($season) !== '') {
            foreach (self::schoolUniformForSeason($schoolId, $season) as $u) $uniformItemIds[(int)$u['item_id']] = true;
        } else {
            foreach (Database::fetchColumn('SELECT DISTINCT item_id FROM school_items WHERE school_id = ? AND is_active = 1', [$schoolId]) as $iid) {
                $uniformItemIds[(int)$iid] = true;
            }
        }
        $uniformIds = array_keys($uniformItemIds);
        $cond = 'i.school_id = ?';
        $params = [$schoolId];
        if ($uniformIds) {
            $cond = '(i.school_id = ? OR p.item_id IN (' . Database::placeholders($uniformIds) . '))';
            $params = array_merge([$schoolId], $uniformIds);
        }
        $generic = Database::fetchAll(
            "SELECT p.id, p.code, p.name, p.item_id, p.school_id, p.fabric_variant_id, p.sets_per_student, p.priority,
                    i.name AS item_name, i.wearer AS item_wearer, i.class_range AS item_class_range,
                    (SELECT COUNT(*) FROM pattern_groups g WHERE g.pattern_id = p.id) AS groups_count,
                    (SELECT COUNT(*) FROM pattern_sizes ps WHERE ps.pattern_id = p.id) AS sizes_count,
                    (SELECT COUNT(*) FROM pattern_group_sizes gs JOIN pattern_groups g ON g.id = gs.group_id WHERE g.pattern_id = p.id) AS group_sizes_count
               FROM patterns p
               JOIN items i ON i.id = p.item_id
              WHERE p.school_id IS NULL AND p.is_active = 1 AND $cond
              ORDER BY p.priority, p.id",
            $params
        );
        $all = $own;
        foreach ($generic as $g) {
            if (!empty($ownItemIds[(int)$g['item_id']])) continue;
            $all[] = $g;
        }
        usort($all, fn($a, $b) => [(int)$a['priority'], (int)$a['id']] <=> [(int)$b['priority'], (int)$b['id']]);
        return $all;
    }

    /** The school's active patterns (including applicable generic ones) that say which classes wear them. */
    public static function defaultPatterns(int $schoolId, ?string $season = null): array
    {
        $uniformByItem = [];
        if ($season !== null && trim($season) !== '') {
            foreach (self::schoolUniformForSeason($schoolId, $season) as $u) {
                $uniformByItem[(int)$u['item_id']] = $u;
            }
        }
        $out = [];
        foreach (self::applicableSchoolPatterns($schoolId, $season) as $r) {
            if ((int)$r['groups_count'] <= 0) continue;
            $iid = (int)$r['item_id'];
            $hasUniform = isset($uniformByItem[$iid]);
            $sets = $hasUniform ? (float)$uniformByItem[$iid]['sets_per_student'] : (float)$r['sets_per_student'];
            $out[] = [
                'pattern_id' => (int)$r['id'],
                'item_id' => $iid,
                'sets' => $sets,
                'sets_source' => $hasUniform ? 'uniform' : 'pattern',
                'buffer_pct' => null,
                'growth_pct' => null,
                'extra_qty' => null,
                'priority' => (int)$r['priority'],
            ];
        }
        return $out;
    }

    /**
     * Attach per-pattern expected figures (who wears it, students, garments, in stock, to cut, fabric metres and
     * cutting-standard status) from already-calculated plan lines and fabric status. Shared by preview and load.
     */
    public static function enrichPatterns(array $planPatterns, array $lines, array $fabrics, int $schoolId, bool $inForce, ?string $season = null): array
    {
        if (!$planPatterns) return [];
        $pids = array_values(array_unique(array_map(fn($pt) => (int)$pt['pattern_id'], $planPatterns)));
        $itemWearers = [];
        $patternDefaultSets = [];
        foreach (Database::fetchAll(
            'SELECT p.id, p.sets_per_student, i.wearer FROM patterns p JOIN items i ON i.id = p.item_id WHERE p.id IN (' . Database::placeholders($pids) . ')',
            $pids
        ) as $pr) {
            $itemWearers[(int)$pr['id']] = $pr['wearer'] !== null ? (string)$pr['wearer'] : null;
            $patternDefaultSets[(int)$pr['id']] = (float)$pr['sets_per_student'];
        }
        $uniformByItem = [];
        if ($season !== null && trim($season) !== '') {
            foreach (self::schoolUniformForSeason($schoolId, $season) as $u) {
                $uniformByItem[(int)$u['item_id']] = $u;
            }
        }
        $groupsByPattern = [];
        foreach (Database::fetchAll(
            'SELECT pattern_id, label, classes, gender FROM pattern_groups WHERE pattern_id IN (' . Database::placeholders($pids) . ') ORDER BY sort, id',
            $pids
        ) as $g) {
            $pid = (int)$g['pattern_id'];
            $label = trim((string)$g['label']);
            if ($label === '') $label = 'Classes ' . trim((string)$g['classes']);
            $eff = self::intersectGender((string)$g['gender'], $itemWearers[$pid] ?? null);
            $gender = $eff['effective'] ?? (string)$g['gender'];
            $lower = strtolower($label);
            if ($gender === 'boys' && !str_contains($lower, 'boy')) {
                $part = $label . ' boys';
            } elseif ($gender === 'girls' && !str_contains($lower, 'girl')) {
                $part = $label . ' girls';
            } elseif ($gender === 'both' && !str_contains($lower, 'boy') && !str_contains($lower, 'girl')) {
                $part = $label . ' boys & girls';
            } else {
                $part = $label;
            }
            $groupsByPattern[$pid][] = $part;
        }

        $fabricLabels = [];
        foreach ($fabrics as $f) {
            $fabricLabels[(int)$f['fabric_variant_id']] = (string)($f['label'] ?? '');
        }

        $linesByPattern = [];
        foreach ($lines as $l) {
            $linesByPattern[(int)$l['pattern_id']][] = $l;
        }

        $out = [];
        foreach ($planPatterns as $pt) {
            $pid = (int)$pt['pattern_id'];
            $itemId = (int)$pt['item_id'];
            $patLines = $linesByPattern[$pid] ?? [];
            $studentsByGroup = [];
            $garments = 0.0;
            $inStock = 0.0;
            $inStockPrep = 0.0;
            $toCut = 0.0;
            $fabricByVar = [];
            $stdLines = 0;
            $missingSizes = [];
            foreach ($patLines as $l) {
                $gid = (int)$l['group_id'];
                if (!isset($studentsByGroup[$gid])) {
                    $studentsByGroup[$gid] = (int)$l['students'];
                }
                $garments += $inForce ? (float)($l['approved_qty'] ?? 0) : (float)($l['working_qty'] ?? 0);
                $inStock += (float)($l['stock_allocated'] ?? 0);
                $inStockPrep += (float)($l['stock_preparation'] ?? 0);
                $toCut += (float)($l['to_make'] ?? 0);
                if (!empty($l['fabrics']) && is_array($l['fabrics'])) {
                    $stdLines++;
                    foreach ($l['fabrics'] as $lf) {
                        $fid = (int)$lf['fabric_variant_id'];
                        $fabricByVar[$fid] = round(($fabricByVar[$fid] ?? 0.0) + (float)($lf['required_m'] ?? 0), 3);
                    }
                } elseif ($l['fabric_variant_id'] !== null) {
                    $stdLines++;
                    $fid = (int)$l['fabric_variant_id'];
                    $fabricByVar[$fid] = round(($fabricByVar[$fid] ?? 0.0) + (float)($l['required_m'] ?? 0), 3);
                } else {
                    $sz = trim((string)($l['size'] ?? ''));
                    if ($sz !== '' && !in_array($sz, $missingSizes, true)) $missingSizes[] = $sz;
                }
            }
            $lineCount = count($patLines);
            if ($lineCount === 0) {
                $hasStandard = (bool)Database::value(
                    "SELECT 1 FROM boms WHERE output_item_id = ? AND status = 'active' AND (pattern_id = ? OR pattern_id IS NULL) AND (school_id = ? OR school_id IS NULL) LIMIT 1",
                    [$itemId, $pid, $schoolId]
                );
                $fabricM = $hasStandard ? 0.0 : null;
            } else {
                $hasStandard = $stdLines === $lineCount;
                $fabricM = $stdLines > 0 ? round(array_sum($fabricByVar), 3) : null;
            }

            $patFabrics = [];
            foreach ($fabricByVar as $fid => $reqM) {
                $label = $fabricLabels[$fid] ?? '';
                if ($label === '') {
                    $v = Stock::variant($fid);
                    $label = (string)($v['label'] ?? '');
                    $fabricLabels[$fid] = $label;
                }
                $patFabrics[] = [
                    'fabric_variant_id' => $fid,
                    'label' => $label,
                    'required_m' => $reqM,
                ];
            }

            $hasUniform = isset($uniformByItem[$itemId]);
            $defaultSets = $hasUniform ? (float)$uniformByItem[$itemId]['sets_per_student'] : ($patternDefaultSets[$pid] ?? (float)$pt['sets']);
            $setsSource = $hasUniform ? 'uniform' : 'pattern';

            $out[] = $pt + [
                'groups_summary' => implode(' · ', $groupsByPattern[$pid] ?? []),
                'students' => array_sum($studentsByGroup),
                'garments' => round($garments, 3),
                'in_stock' => round($inStock, 3),
                'in_stock_preparation' => round($inStockPrep, 3),
                'to_cut' => round($toCut, 3),
                'fabric_m' => $fabricM,
                'has_cutting_standard' => $hasStandard,
                'missing_standard_sizes' => $missingSizes,
                'fabrics' => $patFabrics,
                'cutting_standard_url' => "/production/bom/standard?item={$itemId}&school={$schoolId}&pattern={$pid}",
                'sets_source' => $setsSource,
                'default_sets' => $defaultSets,
            ];
        }
        return $out;
    }

    /** Strength map for a school and season: "class_label|gender" => students. */
    private static function strengthMap(int $schoolId, string $season): array
    {
        $strength = [];
        foreach (Database::fetchAll('SELECT class_label, gender, students FROM school_strength WHERE school_id = ? AND season = ?', [$schoolId, $season]) as $r) {
            $strength[$r['class_label'] . '|' . $r['gender']] = (int)$r['students'];
        }
        return $strength;
    }

    /**
     * Build the quota skeleton from pattern rows and strength: one entry per class group and size.
     * A student is counted only when the garment's wearer, the class group AND the school's uniform list all agree, and
     * only once per garment: when two patterns dress the same class, the first pattern (release order) takes them.
     */
    private static function buildQuotaLines(array $patternRows, array $strength, array $uniform = []): array
    {
        $uniformByItem = array_column($uniform, null, 'item_id');
        $takenBy = [];
        $itemIds = array_values(array_unique(array_map(fn($pp) => (int)$pp['item_id'], $patternRows)));
        $wearers = [];
        if ($itemIds) {
            foreach (Database::fetchAll('SELECT id, wearer FROM items WHERE id IN (' . Database::placeholders($itemIds) . ')', $itemIds) as $ir) {
                $wearers[(int)$ir['id']] = $ir['wearer'] !== null ? (string)$ir['wearer'] : null;
            }
        }
        $want = [];
        foreach ($patternRows as $pp) {
            $itemId = (int)$pp['item_id'];
            $wearer = $wearers[$itemId] ?? null;
            foreach (Database::fetchAll('SELECT * FROM pattern_groups WHERE pattern_id = ? ORDER BY sort, id', [(int)$pp['pattern_id']]) as $g) {
                $classes = array_values(array_filter(explode(',', (string)$g['classes']), fn($c) => $c !== ''));
                $eff = self::intersectGender((string)$g['gender'], $wearer);
                $effGender = $eff['effective'];
                $sexes = $effGender === 'both' ? ['boys', 'girls'] : ($effGender === null ? [] : [$effGender]);
                $u = $uniformByItem[$itemId] ?? null;
                $students = 0;
                $notInUniform = 0;
                $already = [];
                $counted = [];
                foreach ($classes as $c) {
                    foreach ($sexes as $sex) {
                        $n = $strength["$c|$sex"] ?? 0;
                        if ($u && ($u['ended'] || ($u['classes'] && !in_array($c, $u['classes'], true)) || !in_array($u['gender'], ['both', $sex], true))) {
                            $notInUniform += $n;
                            continue;
                        }
                        $k = "$itemId|$c|$sex";
                        if (isset($takenBy[$k]) && $takenBy[$k] !== (int)$pp['pattern_id']) {
                            $already[$takenBy[$k]] = ($already[$takenBy[$k]] ?? 0) + $n;
                            continue;
                        }
                        $takenBy[$k] = (int)$pp['pattern_id'];
                        $students += $n;
                        $counted[$sex] = true;
                    }
                }
                $notes = [];
                if ($notInUniform > 0 && $u['ended']) {
                    $notes[] = $u['item_name'] . ': the school wears it only until ' . $u['last_season'] . ', so nothing is planned.';
                } elseif ($notInUniform > 0) {
                    $who = $u['gender'] === 'both' ? '' : ' ' . $u['gender'];
                    $where = $u['classes'] ? ' in classes ' . ClassLabels::text($u['classes']) : '';
                    $notes[] = number_format($notInUniform) . ' students of ' . $u['item_name'] . " ({$g['label']}) are not counted: the school's uniform list gives it to$who$where only.";
                }
                foreach ($already as $otherId => $n) {
                    if ($n <= 0) continue;
                    $notes[] = 'Two patterns dress the same ' . number_format($n) . ' students in the same garment: ' . self::patternName($otherId) . ' and ' . self::patternName((int)$pp['pattern_id'])
                        . ". They are counted once, on the first. Remove one from this card, or change its classes.";
                }
                // The line says who it really counts, e.g. 'boys' for a both-group whose uniform line is boys only.
                if ($effGender === 'both' && count($counted) === 1) $effGender = (string)array_key_first($counted);
                $vids = array_map('intval', Database::fetchColumn('SELECT gs.variant_id FROM pattern_group_sizes gs JOIN item_variants v ON v.id = gs.variant_id WHERE gs.group_id = ? ORDER BY v.sort_order, v.id', [(int)$g['id']]));
                foreach ($vids as $vid) {
                    $want[(int)$g['id'] . '|' . $vid] = [
                        'pattern_id' => (int)$pp['pattern_id'], 'group_id' => (int)$g['id'], 'gender' => $effGender ?? (string)$g['gender'],
                        'group_gender' => (string)$g['gender'], 'wearer_note' => $eff['note'], 'item_id' => $itemId, 'variant_id' => $vid,
                        'students' => $students, 'pp' => $pp, 'group_label' => $g['label'], 'group_sizes' => count($vids), 'notes' => $notes, 'buy_pct' => $u['buy_pct'] ?? 100.0,
                    ];
                }
            }
        }
        return $want;
    }

    /** "2,500 students, let's add 300 for safety": every class is counted 2,800 / 2,500 times. */
    private static function extraFactor(array $plan, array $strength): float
    {
        $all = array_sum($strength);
        return $all > 0 ? ($all + (int)($plan['extra_students'] ?? 0)) / $all : 1.0;
    }

    private static function patternName(int $id): string
    {
        return (string)Database::value("SELECT CONCAT(name, ' (', code, ')') FROM patterns WHERE id = ?", [$id]);
    }

    /**
     * What changed in the school's own details since the card's students were counted: strength, classes, sizes and sets.
     * The card never changes by itself; the planner works it out again (draft) or revises it (approved).
     * @return string[]
     */
    public static function inputChanges(array $plan, array $lines): array
    {
        if (!$lines || in_array($plan['status'], ['closed', 'cancelled'], true)) return [];
        $schoolId = (int)$plan['school_id'];
        $season = (string)$plan['season'];
        $rows = Database::fetchAll('SELECT pp.*, pt.item_id, pt.name FROM plan_patterns pp JOIN patterns pt ON pt.id = pp.pattern_id WHERE pp.plan_id = ? ORDER BY pp.priority, pp.id', [(int)$plan['id']]);
        $uniform = self::uniformWithEnded($schoolId, $season);
        $now = self::buildQuotaLines($rows, self::strengthMap($schoolId, $season), $uniform);
        $then = [];
        foreach ($lines as $l) $then[(int)$l['group_id'] . '|' . (int)$l['variant_id']] = $l;
        $fix = (int)$plan['revision'] > 0 ? 'Revise this card to use the new numbers.' : 'Work the quota out again to use the new numbers.';
        $out = [];
        $seen = [];
        $reshaped = [];
        foreach ($now as $k => $w) {
            $old = $then[$k] ?? null;
            if (!$old) { $reshaped[$w['pattern_id']] = true; continue; }
            if (isset($seen[$w['group_id']])) continue;
            $seen[$w['group_id']] = true;
            if ((int)$old['students'] !== $w['students']) {
                $out[] = 'Students of ' . self::patternName($w['pattern_id']) . ", {$w['group_label']}: " . number_format((int)$old['students']) . ' when this card was worked out, ' . number_format($w['students']) . " now. $fix";
            }
        }
        foreach ($now as $k => $w) {
            $was = isset($then[$k]) ? (float)(json_decode((string)$then[$k]['calc'], true)['buy_pct'] ?? 100) : $w['buy_pct'];
            if (abs($was - $w['buy_pct']) > 0.001) $out[$w['pattern_id'] . ':buy'] = self::patternName($w['pattern_id']) . ': ' . Stock::fmt($was) . ' of 100 students were counted as buyers, the uniform list now says ' . Stock::fmt($w['buy_pct']) . ". $fix";
        }
        foreach ($then as $k => $l) if (!isset($now[$k]) && (float)$l['proposed_qty'] > 0) $reshaped[(int)$l['pattern_id']] = true;
        foreach (array_keys($reshaped) as $pid) $out[] = 'The class groups or sizes of ' . self::patternName($pid) . " changed after this card was worked out. $fix";
        $setsNow = array_column($uniform, 'sets_per_student', 'item_id');
        foreach ($rows as $r) {
            $u = $setsNow[(int)$r['item_id']] ?? null;
            if ($u !== null && abs((float)$u - (float)$r['sets']) > 0.001) {
                $out[] = $r['name'] . ': the uniform list says ' . Stock::fmt((float)$u) . ' sets per student, this card uses ' . Stock::fmt((float)$r['sets']) . '. Change it on the card if that is not on purpose.';
            }
        }
        foreach ($lines as $l) {
            if ($l['adjusted_qty'] === null || $l['adjusted_for'] === null || abs((float)$l['adjusted_for'] - (float)$l['proposed_qty']) < 0.5 || (int)$plan['revision'] > 0 && $plan['status'] === 'approved') continue;
            $out[] = $l['pattern_name'] . ' size ' . $l['size'] . ': changed by hand to ' . Stock::fmt((float)$l['adjusted_qty']) . ' when ' . Stock::fmt((float)$l['adjusted_for']) . ' were needed; now ' . Stock::fmt((float)$l['proposed_qty']) . ' are. Keep ' . Stock::fmt((float)$l['adjusted_qty']) . ', or clear the change to take the new number.';
        }
        return array_values($out);
    }

    /**
     * Uniform items the school wears that are bought ready-made (socks, belts, ties): what the students need, less what is
     * in stock, already given, on order or asked for. They have no pattern, so the quota lines never show them.
     */
    public static function boughtItems(array $plan): array
    {
        $out = [];
        foreach (self::boughtNeeds($plan) as $vid => $n) {
            $req = $n['required_qty'];
            $given = min($req, self::servedByVariant($plan, [$vid])[$vid] ?? 0.0);
            $free = 0.0;
            foreach (self::countedBuckets($plan, $vid) as $b) $free += $b['ready'] + $b['preparation'];
            $po = fn(string $whose, array $p) => (float)Database::value("SELECT COALESCE(SUM(GREATEST(pl.qty - pl.received_qty, 0)), 0) FROM purchase_order_lines pl JOIN purchase_orders p ON p.id = pl.po_id WHERE pl.variant_id = ? AND $whose AND p.status IN " . self::OPEN_PO, [$vid, ...$p]);
            $req1 = fn(string $whose, array $p) => (float)Database::value("SELECT COALESCE(SUM(GREATEST(x.qty - x.ordered_qty - x.closed_qty - x.covered_qty, 0)), 0) FROM purchase_requisition_lines x JOIN purchase_requisitions r ON r.id = x.requisition_id
                WHERE x.variant_id = ? AND $whose AND r.status IN ('pending_approval','approved','part_converted')", [$vid, ...$p]);
            $mine = $po('pl.plan_id = ?', [(int)$plan['id']]);
            $mineReq = $req1('r.plan_id = ?', [(int)$plan['id']]);
            $openPo = $po('pl.plan_id IS NULL', []);
            $openReq = $req1('r.plan_id IS NULL', []);
            // Shared socks: cards approved before this one have the first right to what is there and to orders made for nobody in particular.
            $before = 0.0;
            $whom = [];
            foreach (Database::fetchAll('SELECT * FROM school_production_plans p WHERE p.id <> ? AND ' . self::IN_FORCE . ((int)$plan['revision'] > 0 ? ' AND (p.approved_at < ? OR (p.approved_at = ? AND p.id < ?))' : ''),
                (int)$plan['revision'] > 0 ? [(int)$plan['id'], $plan['approved_at'], $plan['approved_at'], (int)$plan['id']] : [(int)$plan['id']]) as $o) {
                $theirs = self::boughtNeeds($o)[$vid]['required_qty'] ?? 0.0;
                if ($theirs <= 0) continue;
                $q = max(0.0, $theirs - (self::servedByVariant($o, [$vid])[$vid] ?? 0.0) - $po('pl.plan_id = ?', [(int)$o['id']]) - $req1('r.plan_id = ?', [(int)$o['id']]));
                if ($q > 0) { $before += $q; $whom[] = $o['plan_no']; }
            }
            $take = fn(float $have) => max(0.0, round($have - min($have, $before), 3));
            $own = $take($free);
            $before = max(0.0, $before - $free);
            $order = round($mine + $take($openPo), 3);
            $before = max(0.0, $before - $openPo);
            $asked = round($mineReq + $take($openReq), 3);
            $out[] = $n + ['variant_id' => $vid, 'given_qty' => $given, 'in_hand_qty' => round($own, 3), 'on_order_qty' => $order, 'on_requisition_qty' => $asked, 'kept_for_others' => round($free - $own, 3), 'others' => $whom,
                'short_qty' => max(0.0, ceil(round($req - $given - $own - $order - $asked, 3)))];
        }
        return $out;
    }

    /** What the students need of each bought item, before stock and orders: the same buffer, growth and extras as the garments. @return array<int, array> by variant */
    private static function boughtNeeds(array $plan): array
    {
        $schoolId = (int)$plan['school_id'];
        $strength = self::strengthMap($schoolId, (string)$plan['season']);
        $more = self::extraFactor($plan, $strength) * (1 + (float)$plan['growth_pct'] / 100) * (1 + (float)$plan['buffer_pct'] / 100);
        $planned = array_flip(array_map('intval', Database::fetchColumn('SELECT DISTINCT pt.item_id FROM plan_patterns pp JOIN patterns pt ON pt.id = pp.pattern_id WHERE pp.plan_id = ?', [(int)$plan['id']])));
        $out = [];
        foreach (self::schoolUniformForSeason($schoolId, (string)$plan['season']) as $u) {
            if (!$u['bought'] || isset($planned[$u['item_id']])) continue;
            $students = 0;
            foreach ($strength as $k => $n) {
                [$c, $sex] = explode('|', $k, 2);
                if ((!$u['classes'] || in_array($c, $u['classes'], true)) && in_array($u['gender'], ['both', $sex], true)) $students += $n;
            }
            $need = $students * $u['buy_pct'] / 100 * $u['sets_per_student'] * $more;
            $variants = Database::fetchAll('SELECT id, size FROM item_variants WHERE item_id = ? AND is_active = 1 ORDER BY sort_order, id', [$u['item_id']]);
            if ($need <= 0 || !$variants) continue;
            $vids = array_map(fn($v) => (int)$v['id'], $variants);
            [$system, $imported] = self::history($plan, $vids);
            $sold = array_sum($system) + array_sum($imported);
            $byHistory = $sold >= $need * Settings::num('size_history_min_pct', 30) / 100 && $sold > 0;
            foreach ($variants as $v) {
                $vid = (int)$v['id'];
                $share = $byHistory ? (($system[$vid] ?? 0) + ($imported[$vid] ?? 0)) / $sold : 1 / count($variants);
                $req = ceil(round($need * $share + ($share > 0 ? (float)$plan['extra_qty'] : 0), 6));
                if ($req <= 0) continue;
                $sv = Stock::variant($vid);
                $out[$vid] = ['item_id' => $u['item_id'], 'label' => $sv['label'], 'sku' => $sv['variant_sku'], 'uom' => $sv['uom'], 'size' => $v['size'], 'students' => $students, 'sets' => $u['sets_per_student'], 'buy_pct' => $u['buy_pct'],
                    'required_qty' => $req, 'even_split' => !$byHistory && count($variants) > 1];
            }
        }
        return $out;
    }

    /**
     * Pieces of a size the school's own job cards have still to make (released or not), less what the school's earlier
     * orders are already waiting for, so an order does not make them a second time.
     * @return array{qty: float, plans: string[]}|null
     */
    public static function comingFor(int $schoolId, int $variantId, int $orderId): ?array
    {
        $qty = 0.0;
        $plans = [];
        foreach (Database::fetchAll('SELECT l.*, p.plan_no FROM plan_lines l JOIN school_production_plans p ON p.id = l.plan_id WHERE p.school_id = ? AND l.variant_id = ? AND ' . self::IN_FORCE, [$schoolId, $variantId]) as $l) {
            $left = (float)$l['to_make'] - (self::completedByLine((int)$l['plan_id'])[(int)$l['id']] ?? 0.0);
            if ($left <= 0) continue;
            $qty += $left;
            $plans[(string)$l['plan_no']] = true;
        }
        if ($qty <= 0) return null;
        $qty -= (float)Database::value("SELECT COALESCE(SUM(GREATEST(sl.qty - sl.reserved_qty - sl.dispatched_qty, 0)), 0) FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id
            WHERE so.school_id = ? AND sl.variant_id = ? AND so.id < ? AND so.status IN ('confirmed','to_produce','ready','part_dispatched')", [$schoolId, $variantId, $orderId]);
        return $qty > 0 ? ['qty' => round($qty, 3), 'plans' => array_keys($plans)] : null;
    }

    /** 11: finished pieces of the card's sizes lying free at places the card does not count. @return string[] */
    public static function stockElsewhere(array $plan, array $lines): array
    {
        $out = [];
        $places = array_map('intval', Database::fetchColumn("SELECT id FROM locations WHERE type IN ('warehouse','shop','stall','unit') AND tracks_stock = 1 AND is_active = 1 ORDER BY id"));
        $byItem = [];
        foreach ($lines as $l) if ((float)$l['to_make'] > 0) $byItem[(int)$l['item_id']][(int)$l['variant_id']] = true;
        foreach ($byItem as $itemId => $vids) {
            $at = [];
            foreach (array_keys($vids) as $vid) {
                $counted = self::countedBuckets($plan, $vid);
                $own = self::completedByVariantLocation((int)$plan['id'])[$vid] ?? [];
                foreach (self::stockBucketsByLocation($vid, $places) as $loc => $b) {
                    // the card's own pieces, delivered straight to a stall, are counted as made
                    $q = $b['ready'] + $b['preparation'] - ($counted[$loc]['ready'] ?? 0) - ($counted[$loc]['preparation'] ?? 0) - ($own[$loc] ?? 0);
                    if ($q > 0.0005) $at[$loc] = ($at[$loc] ?? 0) + $q;
                }
            }
            foreach ($at as $loc => $q) $out[] = Stock::fmt($q) . ' pieces of ' . Database::value('SELECT name FROM items WHERE id = ?', [$itemId]) . ' are at ' . Stock::location($loc)['name'] . ' and are not counted here. Count that place on the card (Edit), or send them to the warehouse, before making more.';
        }
        return $out;
    }

    /** Things about the card's garments somebody should know: pieces lost, still coming from an old card, sent out for a logo, or late. @return string[] */
    public static function aboutPieces(array $plan, array $lines): array
    {
        $out = [];
        $vids = [];
        foreach ($lines as $l) {
            $vids[(int)$l['variant_id']] = $l;
            if ((float)$l['lost_qty'] > 0) $out[] = Stock::fmt((float)$l['lost_qty']) . ' pieces of ' . $l['pattern_name'] . ' size ' . $l['size'] . ' were made for this card and are gone (written off, lost on the way or sold to others). They are offered to be made again.';
        }
        if (!$vids) return $out;
        foreach ($vids as $vid => $l) {
            foreach (self::sentForWork($plan, $vid) as $w) $out[] = Stock::fmt($w['qty']) . ' of ' . $l['pattern_name'] . ' size ' . $l['size'] . ' are at ' . $w['unit'] . ' for more work (' . $w['wo_no'] . '). They are not finished yet.';
        }
        $in = Database::placeholders(array_keys($vids));
        foreach (Database::fetchAll("SELECT w.wo_no, u.name AS unit, p.plan_no, SUM(GREATEST(wl.planned_qty - wl.good_qty, 0)) AS q FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id JOIN school_production_plans p ON p.id = w.plan_id JOIN locations u ON u.id = w.unit_location_id
            WHERE wl.variant_id IN ($in) AND p.id <> ? AND p.school_id = ? AND p.status IN ('closed','cancelled') AND w.status IN ('released','fabric_issued','in_progress','part_received') GROUP BY w.id, w.wo_no, u.name, p.plan_no HAVING q > 0",
            array_merge(array_keys($vids), [(int)$plan['id'], (int)$plan['school_id']])) as $w) {
            $out[] = Stock::fmt((float)$w['q']) . ' pieces are still coming from ' . $w['unit'] . ' on ' . $w['wo_no'] . ' of the closed card ' . $w['plan_no'] . '. Recheck this card when they arrive, before making more.';
        }
        foreach (Database::fetchAll("SELECT w.wo_no, SUM(rl.rejected_qty - rl.rework_qty - rl.seconds_qty - rl.scrap_pcs) AS q FROM work_orders w JOIN wo_receipts rc ON rc.wo_id = w.id JOIN wo_receipt_lines rl ON rl.receipt_id = rc.id
            WHERE w.plan_id = ? AND w.status = 'closed' GROUP BY w.id, w.wo_no HAVING q > 0", [(int)$plan['id']]) as $w) $out[] = Stock::fmt((float)$w['q']) . ' rejected pieces of ' . $w['wo_no'] . ' still need a decision (repair, seconds or scrap). Until then they are not offered to be made again.';
        if (!empty($plan['needed_by']) && !in_array($plan['status'], ['closed', 'cancelled'], true)) {
            $by = (string)$plan['needed_by'];
            foreach (Database::fetchAll("SELECT w.wo_no, u.name AS unit, w.due_date FROM work_orders w JOIN locations u ON u.id = w.unit_location_id WHERE w.plan_id = ? AND w.status IN ('released','fabric_issued','in_progress','part_received') AND w.due_date > ? ORDER BY w.due_date DESC LIMIT 3", [(int)$plan['id'], $by]) as $w) {
                $out[] = $w['wo_no'] . ' at ' . $w['unit'] . ' is due on ' . date('d M Y', strtotime($w['due_date'])) . ', after ' . date('d M Y', strtotime($by)) . ' when the goods are needed.';
            }
            $left = array_sum(array_map(fn($l) => max(0.0, (float)$l['to_make'] - (float)$l['released_qty']), $lines));
            $days = max(0, (int)floor((strtotime($by) - time()) / 86400));
            $perDay = (float)Database::value('SELECT COALESCE(SUM(daily_capacity_pcs), 0) FROM locations WHERE type = \'unit\' AND is_active = 1');
            if ($left > 0 && $perDay > 0 && $left / $perDay > $days) $out[] = Stock::fmt($left) . ' pieces are not given to a unit yet. All units together make about ' . Stock::fmt($perDay) . " a day, so they need " . ceil($left / $perDay) . " days and only $days are left.";
        }
        return $out;
    }

    /** 7: sizes with more pieces already on work cards than the quota now asks for. @return string[] */
    public static function tooManyInWork(array $lines, bool $inForce): array
    {
        $out = [];
        foreach ($lines as $l) {
            $over = round((float)$l['released_qty'] - self::workingQty($l, $inForce), 3);
            if ($over > 0) $out[] = $l['pattern_name'] . ' size ' . $l['size'] . ': ' . Stock::fmt((float)$l['released_qty']) . ' are already on work cards but only ' . Stock::fmt(self::workingQty($l, $inForce)) . ' are needed. ' . Stock::fmt($over) . ' too many: reduce or stop a work card if you still can.';
        }
        return $out;
    }

    /**
     * SJ-3: Uniform coverage — compare the school's uniform list for $season and its student strength against
     * $inspectedPatterns (after SJ-1 wearer intersection).
     */
    public static function uniformCoverage(int $schoolId, string $season, array $inspectedPatterns, array $strength): array
    {
        $uniform = self::schoolUniformForSeason($schoolId, $season);
        $pids = array_values(array_unique(array_map(fn($pt) => (int)($pt['pattern_id'] ?? $pt['id']), $inspectedPatterns)));
        $patMeta = [];
        foreach ($inspectedPatterns as $pt) {
            $pid = (int)($pt['pattern_id'] ?? $pt['id']);
            $patMeta[$pid] = $pt;
        }
        $coveredByItem = [];
        $patternsByItem = [];
        $plannedItemsByClassGender = [];
        if ($pids) {
            $groups = Database::fetchAll(
                'SELECT g.id, g.pattern_id, g.label, g.classes, g.gender,
                        (SELECT COUNT(*) FROM pattern_group_sizes gs WHERE gs.group_id = g.id) AS sz_count
                   FROM pattern_groups g
                  WHERE g.pattern_id IN (' . Database::placeholders($pids) . ')
                  ORDER BY g.sort, g.id',
                $pids
            );
            foreach ($groups as $g) {
                if ((int)$g['sz_count'] <= 0) continue;
                $pid = (int)$g['pattern_id'];
                $pm = $patMeta[$pid] ?? null;
                if (!$pm) continue;
                $iid = (int)$pm['item_id'];
                $itemName = (string)($pm['item_name'] ?? '');
                $wearer = $pm['item_wearer'] ?? null;
                $eff = self::intersectGender((string)$g['gender'], $wearer)['effective'];
                if ($eff === null) continue;
                $sexes = $eff === 'both' ? ['boys', 'girls'] : [$eff];
                $classes = array_values(array_filter(explode(',', (string)$g['classes']), fn($c) => $c !== ''));
                $patternsByItem[$iid][$pid] = (string)($pm['name'] ?? '');
                foreach ($classes as $c) {
                    foreach ($sexes as $sex) {
                        $coveredByItem[$iid][$c][$sex] = true;
                        $plannedItemsByClassGender["$c|$sex"][$iid] = $itemName;
                    }
                }
            }
        }

        // All classes with students in strength, in school order.
        $strengthClassesSet = [];
        foreach ($strength as $k => $cnt) {
            if ($cnt <= 0) continue;
            [$cls] = explode('|', $k, 2);
            $strengthClassesSet[$cls] = true;
        }
        $strengthClasses = ClassLabels::sort(array_keys($strengthClassesSet));

        $lines = [];
        $gaps = [];
        $partial = [];
        $coveredCount = 0;

        foreach ($uniform as $u) {
            $iid = $u['item_id'];
            $itemName = $u['item_name'];
            $uClasses = $u['classes'];
            $checkClasses = $uClasses ?: $strengthClasses;
            $uSexes = $u['gender'] === 'both' ? ['boys', 'girls'] : [$u['gender']];

            $covClassesSet = [];
            $missClassesSet = [];
            $missSexesSet = [];
            $missBoys = 0;
            $missGirls = 0;
            $covPairs = 0;
            $missPairs = 0;

            if ($checkClasses) {
                foreach ($checkClasses as $c) {
                    foreach ($uSexes as $sex) {
                        if (!empty($coveredByItem[$iid][$c][$sex])) {
                            $covPairs++;
                            $covClassesSet[$c] = true;
                        } else {
                            $missPairs++;
                            $missClassesSet[$c] = true;
                            $missSexesSet[$sex] = true;
                            $st = $strength["$c|$sex"] ?? 0;
                            if ($sex === 'boys') $missBoys += $st;
                            else $missGirls += $st;
                        }
                    }
                }
            } else {
                // No classes specified on uniform line and no strength entered yet: check whether any ready pattern exists.
                if (!empty($patternsByItem[$iid])) {
                    $covPairs = 1;
                } else {
                    $missPairs = 1;
                    foreach ($uSexes as $sex) $missSexesSet[$sex] = true;
                }
            }

            $covClasses = ClassLabels::sort(array_keys($covClassesSet));
            $missClasses = ClassLabels::sort(array_keys($missClassesSet));
            $missSexes = array_keys($missSexesSet);
            $missGender = count($missSexes) === 1 ? $missSexes[0] : 'both';
            $bought = $u['bought'] && empty($patternsByItem[$iid]);
            $status = $bought ? 'bought' : ($missPairs === 0 ? 'covered' : ($covPairs === 0 ? 'missing' : 'partial'));
            if ($status === 'covered' || $bought) $coveredCount++;

            $prefillClasses = $missClasses ?: $uClasses;
            $addPatternTo = '/production/patterns/new?school_id=' . $schoolId
                . '&item_id=' . $iid
                . ($prefillClasses ? '&classes=' . rawurlencode(ClassLabels::text($prefillClasses)) : '')
                . '&gender=' . rawurlencode($missGender)
                . '&sets=' . rawurlencode((string)$u['sets_per_student']);

            $firstPatId = !empty($patternsByItem[$iid]) ? (int)array_key_first($patternsByItem[$iid]) : null;
            $message = null;
            if ($status === 'missing') {
                $clsText = $uClasses ? ClassLabels::text($uClasses) : '';
                $totalMiss = $missBoys + $missGirls;
                $who = '';
                if ($missBoys > 0 && $missGirls === 0) $who = number_format($missBoys) . " boys will get no {$itemName}.";
                elseif ($missGirls > 0 && $missBoys === 0) $who = number_format($missGirls) . " girls will get no {$itemName}.";
                elseif ($totalMiss > 0) $who = number_format($totalMiss) . " students will get no {$itemName}.";
                $message = $itemName . ($clsText !== '' ? ", classes {$clsText}" : '') . ': no pattern.' . ($who !== '' ? " {$who}" : '');
                $gaps[] = [
                    'key' => 'uniform_gap_' . $iid,
                    'item_id' => $iid,
                    'item_name' => $itemName,
                    'classes' => $uClasses,
                    'classes_text' => $clsText,
                    'gender' => $u['gender'],
                    'missing_students' => $totalMiss,
                    'message' => $message,
                    'action_label' => 'Add pattern',
                    'to' => $addPatternTo,
                    'severity' => 'warn',
                ];
            } elseif ($status === 'partial') {
                $covText = ClassLabels::text($covClasses);
                $uniText = ClassLabels::text($uClasses ?: $checkClasses);
                if ($covText !== $uniText && $uniText !== '') {
                    $message = "{$itemName}: the pattern covers classes {$covText}, the uniform says {$uniText}.";
                } else {
                    $missLabel = count($missSexes) === 1 ? $missSexes[0] : 'some students';
                    $covLabel = $missLabel === 'girls' ? 'boys' : 'girls';
                    $message = "{$itemName}: the pattern covers {$covLabel} only, the uniform says boys and girls.";
                }
                $partial[] = [
                    'key' => 'uniform_partial_' . $iid,
                    'item_id' => $iid,
                    'item_name' => $itemName,
                    'covered_classes' => $covClasses,
                    'missing_classes' => $missClasses,
                    'gender' => $u['gender'],
                    'missing_students' => $missBoys + $missGirls,
                    'message' => $message,
                    'action_label' => 'Add pattern',
                    'to' => $addPatternTo,
                    'pattern_to' => $firstPatId ? "/production/patterns/{$firstPatId}/edit" : null,
                    'severity' => 'warn',
                ];
            }

            $lines[] = [
                'id' => $u['id'],
                'item_id' => $iid,
                'item_name' => $itemName,
                'item_sku' => $u['item_sku'],
                'classes' => $uClasses,
                'classes_text' => $u['classes_text'],
                'gender' => $u['gender'],
                'sets_per_student' => $u['sets_per_student'],
                'season' => $u['season'],
                'season_label' => $u['season_label'],
                'status' => $status,
                'covered_classes' => $covClasses,
                'missing_classes' => $missClasses,
                'missing_students' => $bought ? 0 : $missBoys + $missGirls,
                'buy_pct' => $u['buy_pct'],
                'message' => $message,
                'add_pattern_to' => !in_array($status, ['covered', 'bought'], true) ? $addPatternTo : null,
                'pattern_to' => $firstPatId ? "/production/patterns/{$firstPatId}/edit" : null,
            ];
        }

        // Students left out: every (class, gender) with students > 0 in strength.
        $studentCoverage = [];
        $uncoveredStudents = [];
        foreach ($strengthClasses as $c) {
            foreach (['boys', 'girls'] as $sex) {
                $cnt = $strength["$c|$sex"] ?? 0;
                if ($cnt <= 0) continue;
                $garments = array_values($plannedItemsByClassGender["$c|$sex"] ?? []);
                $row = [
                    'class_label' => $c,
                    'class_name' => ClassLabels::show($c),
                    'gender' => $sex,
                    'students' => $cnt,
                    'garments' => $garments,
                    'covered' => count($garments) > 0,
                ];
                $studentCoverage[] = $row;
                if (!$garments) {
                    $uncoveredStudents[] = [
                        'key' => "uncovered_{$c}_{$sex}",
                        'class_label' => $c,
                        'class_name' => ClassLabels::show($c),
                        'gender' => $sex,
                        'students' => $cnt,
                        'message' => 'Class ' . ClassLabels::show($c) . " {$sex} (" . number_format($cnt) . ' students): nothing is planned.',
                        'severity' => 'warn',
                    ];
                }
            }
        }

        $hasUniform = count($uniform) > 0;
        $noUniformNotice = $hasUniform ? null : [
            'key' => 'no_uniform_list',
            'message' => "The school's uniform is not set: which garments boys and girls wear.",
            'action_label' => 'Set the uniform',
            'to' => "/schools/setup/{$schoolId}",
            'severity' => 'warn',
        ];

        $summaryParts = [];
        if (!$hasUniform) {
            $summaryParts[] = 'Uniform list not set';
        } else {
            $totalU = count($uniform);
            $summaryParts[] = $coveredCount === $totalU
                ? "All {$totalU} uniform " . ($totalU === 1 ? 'item' : 'items') . ' covered'
                : "{$coveredCount} of {$totalU} uniform items covered";
        }
        if ($uncoveredStudents) {
            $uCount = count($uncoveredStudents);
            $summaryParts[] = "{$uCount} class/gender " . ($uCount === 1 ? 'group has' : 'groups have') . ' nothing planned';
        }

        return [
            'has_uniform' => $hasUniform,
            'no_uniform_notice' => $noUniformNotice,
            'lines' => $lines,
            'gaps' => $gaps,
            'partial' => $partial,
            'student_coverage' => $studentCoverage,
            'uncovered_students' => $uncoveredStudents,
            'covered_count' => $coveredCount,
            'total_count' => count($uniform),
            'summary' => implode(' · ', $summaryParts) . '.',
        ];
    }

    /**
     * SJ-1: Check an in-force plan's already-approved lines for students of the wrong gender counted on a
     * boys' or girls' garment (from old data before SJ-1). Does not alter the approved quota.
     */
    public static function wearerQuotaAudit(array $plan, array $lines): array
    {
        if ((int)$plan['revision'] === 0 || in_array($plan['status'], ['closed', 'cancelled'], true) || !$lines) {
            return [];
        }
        $strength = self::strengthMap((int)$plan['school_id'], (string)$plan['season']);
        $itemIds = array_values(array_unique(array_map(fn($l) => (int)$l['item_id'], $lines)));
        $groupIds = array_values(array_unique(array_map(fn($l) => (int)$l['group_id'], $lines)));
        $wearers = [];
        foreach (Database::fetchAll('SELECT id, wearer FROM items WHERE id IN (' . Database::placeholders($itemIds) . ')', $itemIds) as $ir) {
            $wearers[(int)$ir['id']] = $ir['wearer'] !== null ? (string)$ir['wearer'] : null;
        }
        $groupClasses = [];
        foreach (Database::fetchAll('SELECT id, classes FROM pattern_groups WHERE id IN (' . Database::placeholders($groupIds) . ')', $groupIds) as $gr) {
            $groupClasses[(int)$gr['id']] = array_values(array_filter(explode(',', (string)$gr['classes']), fn($c) => $c !== ''));
        }
        $seen = [];
        $extraGirlsOnBoys = 0;
        $extraBoysOnGirls = 0;
        foreach ($lines as $l) {
            $key = (int)$l['pattern_id'] . '|' . (int)$l['group_id'];
            if (isset($seen[$key])) continue;
            $seen[$key] = true;
            $w = self::wearerGender($wearers[(int)$l['item_id']] ?? null);
            if ($w === null) continue;
            $lineGender = (string)$l['gender'];
            if ($lineGender === $w) continue;
            $storedStudents = (int)$l['students'];
            if ($storedStudents <= 0) continue;
            $classes = $groupClasses[(int)$l['group_id']] ?? [];
            $boys = 0;
            $girls = 0;
            foreach ($classes as $c) {
                $boys += $strength["$c|boys"] ?? 0;
                $girls += $strength["$c|girls"] ?? 0;
            }
            if ($w === 'boys') {
                $extra = $lineGender === 'girls'
                    ? ($girls > 0 ? min($storedStudents, $girls) : $storedStudents)
                    : max(0, $storedStudents - $boys);
                if ($girls > 0 && $lineGender === 'both') $extra = min($extra, $girls);
                $extraGirlsOnBoys += $extra;
            } else {
                $extra = $lineGender === 'boys'
                    ? ($boys > 0 ? min($storedStudents, $boys) : $storedStudents)
                    : max(0, $storedStudents - $girls);
                if ($boys > 0 && $lineGender === 'both') $extra = min($extra, $boys);
                $extraBoysOnGirls += $extra;
            }
        }
        $out = [];
        if ($extraGirlsOnBoys > 0) {
            $out[] = [
                'wrong_gender' => 'girls',
                'garment_wearer' => 'boys',
                'extra_students' => $extraGirlsOnBoys,
                'message' => 'This card counted ' . number_format($extraGirlsOnBoys) . " girls for a boys' garment. Revise it to correct the quota.",
            ];
        }
        if ($extraBoysOnGirls > 0) {
            $out[] = [
                'wrong_gender' => 'boys',
                'garment_wearer' => 'girls',
                'extra_students' => $extraBoysOnGirls,
                'message' => 'This card counted ' . number_format($extraBoysOnGirls) . " boys for a girls' garment. Revise it to correct the quota.",
            ];
        }
        return $out;
    }

    /**
     * Check whether a school and season are ready to plan, sharing the exact quota-line builder used by calculate().
     * When $plan is passed, checks the patterns currently attached to that plan; otherwise checks defaultPatterns($schoolId, $season).
     */
    public static function readiness(int $schoolId, string $season, ?array $plan = null): array
    {
        $season = (string)self::normaliseSeason($season);
        $schoolPatterns = self::applicableSchoolPatterns($schoolId, $season);
        $activePatterns = count($schoolPatterns);
        $withoutGroups = [];
        $withoutSizes = [];
        $readyPatterns = 0;

        if ($plan !== null) {
            $planPatterns = Database::fetchAll(
                'SELECT pp.*, pt.code, pt.name, pt.item_id, pt.school_id, pt.fabric_variant_id, i.name AS item_name, i.wearer AS item_wearer, i.class_range AS item_class_range,
                        (SELECT COUNT(*) FROM pattern_groups g WHERE g.pattern_id = pt.id) AS groups_count,
                        (SELECT COUNT(*) FROM pattern_sizes ps WHERE ps.pattern_id = pt.id) AS sizes_count,
                        (SELECT COUNT(*) FROM pattern_group_sizes gs JOIN pattern_groups g ON g.id = gs.group_id WHERE g.pattern_id = pt.id) AS group_sizes_count
                   FROM plan_patterns pp JOIN patterns pt ON pt.id = pp.pattern_id JOIN items i ON i.id = pt.item_id
                  WHERE pp.plan_id = ?
                  ORDER BY pp.priority, pp.id',
                [(int)$plan['id']]
            );
            if ($planPatterns || $plan['status'] !== 'draft' || (int)$plan['revision'] > 0) {
                $inspected = $planPatterns;
                $patternRows = $planPatterns;
            } else {
                // Draft empty plan with no attached patterns picks up newly added school patterns on "Work out again".
                $inspected = $schoolPatterns;
                $patternRows = self::defaultPatterns($schoolId, $season);
            }
        } else {
            $inspected = $schoolPatterns;
            $patternRows = self::defaultPatterns($schoolId, $season);
        }

        $wearerMismatches = [];
        $wearerMissing = [];
        $seenMissingWearer = [];
        $classRangeWarnings = [];
        $fabricMismatches = [];

        foreach ($inspected as $pt) {
            $pid = (int)($pt['pattern_id'] ?? $pt['id']);
            $gc = (int)$pt['groups_count'];
            $sc = (int)$pt['sizes_count'];
            $gsc = (int)$pt['group_sizes_count'];
            $noGroups = $gc === 0;
            $noSizes = $sc === 0 || ($gc > 0 && $gsc === 0);
            if ($noGroups) $withoutGroups[] = ['id' => $pid, 'code' => (string)$pt['code'], 'name' => (string)$pt['name']];
            if ($noSizes) $withoutSizes[] = ['id' => $pid, 'code' => (string)$pt['code'], 'name' => (string)$pt['name']];
            if (!$noGroups && !$noSizes) $readyPatterns++;

            $itemId = (int)$pt['item_id'];
            $itemName = (string)($pt['item_name'] ?? '');
            $wearer = $pt['item_wearer'] ?? null;
            if (($wearer === null || trim((string)$wearer) === '') && empty($seenMissingWearer[$itemId])) {
                $seenMissingWearer[$itemId] = true;
                $wearerMissing[] = [
                    'key' => 'wearer_missing_' . $itemId,
                    'item_id' => $itemId,
                    'item_name' => $itemName,
                    'message' => "{$itemName} has no wearer set.",
                    'action_label' => "Set who wears {$itemName} (boys, girls or unisex)",
                    'to' => "/inventory/items/{$itemId}/edit",
                    'severity' => 'warn',
                ];
            }

            $itemClassRange = trim((string)($pt['item_class_range'] ?? ''));
            $allowedItemClasses = $itemClassRange !== '' ? ClassLabels::expand($itemClassRange) : [];
            $outsideClasses = [];

            if ($gc > 0) {
                $wForced = self::wearerGender($wearer);
                foreach (Database::fetchAll('SELECT id, label, classes, gender FROM pattern_groups WHERE pattern_id = ? ORDER BY sort, id', [$pid]) as $g) {
                    $gLabel = trim((string)$g['label']) ?: 'Classes ' . ClassLabels::text(array_values(array_filter(explode(',', (string)$g['classes']), fn($c) => $c !== '')));
                    $gGender = (string)$g['gender'];
                    if ($wForced !== null && $gGender !== $wForced) {
                        $forText = $gGender === 'both' ? 'boys and girls' : $gGender;
                        $garmentDesc = $wForced === 'boys' ? "boys' garment. Girls are not counted." : "girls' garment. Boys are not counted.";
                        $wearerMismatches[] = [
                            'key' => 'wearer_mismatch_' . $pid . '_' . (int)$g['id'],
                            'pattern_id' => $pid,
                            'pattern_name' => (string)$pt['name'],
                            'group_id' => (int)$g['id'],
                            'group_label' => $gLabel,
                            'item_id' => $itemId,
                            'item_name' => $itemName,
                            'wearer' => (string)$wearer,
                            'group_gender' => $gGender,
                            'message' => "Pattern '{$pt['name']}', group '{$gLabel}' is for {$forText}, but {$itemName} is a {$garmentDesc}",
                            'action_label' => 'Fix the group',
                            'to' => "/production/patterns/{$pid}/edit",
                            'severity' => 'warn',
                        ];
                    }
                    if ($allowedItemClasses) {
                        foreach (array_filter(explode(',', (string)$g['classes']), fn($c) => $c !== '') as $c) {
                            if (!in_array($c, $allowedItemClasses, true)) $outsideClasses[$c] = true;
                        }
                    }
                }
            }
            if ($outsideClasses) {
                $outSorted = ClassLabels::sort(array_keys($outsideClasses));
                $classRangeWarnings[] = [
                    'key' => 'class_range_' . $pid,
                    'pattern_id' => $pid,
                    'pattern_name' => (string)$pt['name'],
                    'item_id' => $itemId,
                    'item_name' => $itemName,
                    'item_class_range' => ClassLabels::text($allowedItemClasses),
                    'outside_classes' => $outSorted,
                    'message' => "Pattern '{$pt['name']}' includes classes " . ClassLabels::text($outSorted) . ", outside {$itemName}'s class range (" . ClassLabels::text($allowedItemClasses) . ").",
                    'action_label' => 'Open pattern',
                    'to' => "/production/patterns/{$pid}/edit",
                    'severity' => 'warn',
                ];
            }

            // AN-15: Flag when a pattern's header fabric differs from the component-1 cutting standard the Job Card buys.
            $patFabId = isset($pt['fabric_variant_id']) && $pt['fabric_variant_id'] !== null ? (int)$pt['fabric_variant_id'] : null;
            if ($patFabId !== null) {
                $stdFabIds = [];
                $patSizes = Database::fetchColumn(
                    'SELECT v.size FROM pattern_sizes ps JOIN item_variants v ON v.id = ps.variant_id WHERE ps.pattern_id = ?',
                    [$pid]
                );
                $checkSizes = $patSizes ?: [null];
                foreach ($checkSizes as $sz) {
                    $szStr = $sz !== null && $sz !== '' ? (string)$sz : null;
                    $b = BomController::activeFor($itemId, $szStr, $schoolId, $pid, 1);
                    if ($b && (int)$b['input_variant_id'] !== $patFabId) {
                        $stdFabIds[(int)$b['input_variant_id']] = true;
                    }
                }
                foreach (Database::fetchColumn("SELECT DISTINCT input_variant_id FROM boms WHERE pattern_id = ? AND status = 'active' AND component_no = 1 AND input_variant_id <> ?", [$pid, $patFabId]) as $bf) {
                    $stdFabIds[(int)$bf] = true;
                }
                if ($stdFabIds) {
                    $patFabLabel = Stock::variant($patFabId)['label'];
                    foreach (array_keys($stdFabIds) as $bomFabId) {
                        $bomFabLabel = Stock::variant((int)$bomFabId)['label'];
                        $fabricMismatches[] = [
                            'key' => 'fabric_mismatch_' . $pid . '_' . $bomFabId,
                            'pattern_id' => $pid,
                            'pattern_name' => (string)$pt['name'],
                            'item_id' => $itemId,
                            'item_name' => $itemName,
                            'pattern_fabric_id' => $patFabId,
                            'pattern_fabric_label' => $patFabLabel,
                            'standard_fabric_id' => (int)$bomFabId,
                            'standard_fabric_label' => $bomFabLabel,
                            'message' => "Pattern '{$pt['name']}' says {$patFabLabel}, its cutting standard buys {$bomFabLabel}.",
                            'action_label' => 'Fix one',
                            'to' => "/production/patterns/{$pid}/edit",
                            'standard_to' => "/production/bom/standard?item={$itemId}&school={$schoolId}&pattern={$pid}",
                            'severity' => 'warn',
                        ];
                    }
                }
            }
        }

        $strength = self::strengthMap($schoolId, $season);
        $strengthRow = Database::fetch(
            'SELECT COUNT(DISTINCT CASE WHEN students > 0 THEN class_label ELSE NULL END) AS classes,
                    COALESCE(SUM(students), 0) AS students
               FROM school_strength
              WHERE school_id = ? AND season = ?',
            [$schoolId, $season]
        );
        $strengthClasses = (int)($strengthRow['classes'] ?? 0);
        $strengthStudents = (int)($strengthRow['students'] ?? 0);
        $hasStrength = $strengthStudents > 0;

        $historySeason = $plan ? ($plan['history_season'] ?? null) : self::previousSeason($season);
        [$defFrom, $defTo] = self::historyWindow($season);
        $from = $plan ? ($plan['history_from'] ?? null) : $defFrom;
        $to = $plan ? ($plan['history_to'] ?? null) : $defTo;
        $hasSales = false;
        if ($historySeason !== null && $historySeason !== '') {
            $hasSales = (bool)Database::value(
                'SELECT 1 FROM sales_history WHERE school_id = ? AND season = ? AND qty > 0 LIMIT 1',
                [$schoolId, $historySeason]
            );
        }
        if (!$hasSales && $from && $to) {
            $hasSales = (bool)Database::value(
                "SELECT 1 FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id
                  WHERE so.school_id = ? AND so.status NOT IN ('draft','cancelled') AND so.order_date BETWEEN ? AND ? AND sl.qty > sl.returned_qty LIMIT 1",
                [$schoolId, $from, $to]
            ) || (bool)Database::value(
                "SELECT 1 FROM pos_bill_lines pl JOIN pos_bills b ON b.id = pl.bill_id
                  WHERE b.school_id = ? AND b.status <> 'void' AND b.billed_at >= ? AND b.billed_at < ? + INTERVAL 1 DAY AND pl.qty > pl.returned_qty LIMIT 1",
                [$schoolId, $from, $to]
            );
        }

        $want = self::buildQuotaLines($patternRows, $strength, self::uniformWithEnded($schoolId, $season));
        $canPlan = count($want) > 0;
        $coverage = self::uniformCoverage($schoolId, $season, $inspected, $strength);

        $issues = [];
        if ($activePatterns === 0) {
            $issues[] = [
                'key' => 'no_patterns',
                'message' => 'This school has no patterns yet.',
                'action_label' => 'Add patterns',
                'to' => '/production/setup?section=patterns&school_id=' . $schoolId,
            ];
        } else {
            if ($plan !== null && count($patternRows) === 0 && ($plan['status'] !== 'draft' || (int)$plan['revision'] > 0)) {
                $issues[] = [
                    'key' => 'no_plan_patterns',
                    'message' => 'This school job card has no patterns attached yet.',
                    'action_label' => 'Add patterns',
                    'to' => '/production/setup?section=patterns&school_id=' . $schoolId,
                ];
            }
            $seenPat = [];
            foreach ($withoutGroups as $pt) {
                $seenPat[$pt['id']] = true;
                $hasNoSizes = false;
                foreach ($withoutSizes as $ws) if ($ws['id'] === $pt['id']) { $hasNoSizes = true; break; }
                $issues[] = [
                    'key' => 'pattern_groups_' . $pt['id'],
                    'message' => $hasNoSizes
                        ? "Pattern '{$pt['name']}' has no class groups or sizes."
                        : "Pattern '{$pt['name']}' has no class groups.",
                    'action_label' => 'Open pattern',
                    'to' => "/production/patterns/{$pt['id']}/edit",
                ];
            }
            foreach ($withoutSizes as $pt) {
                if (!empty($seenPat[$pt['id']])) continue;
                $issues[] = [
                    'key' => 'pattern_sizes_' . $pt['id'],
                    'message' => "Pattern '{$pt['name']}' has no sizes.",
                    'action_label' => 'Open pattern',
                    'to' => "/production/patterns/{$pt['id']}/edit",
                ];
            }
        }
        if (!$hasStrength) {
            $issues[] = [
                'key' => 'no_strength',
                'message' => "No student strength for {$season}.",
                'action_label' => 'Enter strength',
                'to' => '/schools/strength?school_id=' . $schoolId . '&season=' . rawurlencode($season),
            ];
        }
        foreach ($wearerMismatches as $wm) $issues[] = $wm;
        foreach ($classRangeWarnings as $cw) $issues[] = $cw;
        foreach ($fabricMismatches as $fm) $issues[] = $fm;

        $advisoryWarnings = $wearerMissing;
        if ($coverage['no_uniform_notice']) $advisoryWarnings[] = $coverage['no_uniform_notice'];
        foreach ($coverage['gaps'] as $g) $advisoryWarnings[] = $g;
        foreach ($coverage['partial'] as $pr) $advisoryWarnings[] = $pr;
        foreach ($coverage['uncovered_students'] as $us) $advisoryWarnings[] = $us;

        return [
            'school_id' => $schoolId,
            'season' => $season,
            'active_patterns' => $activePatterns,
            'ready_patterns' => $readyPatterns,
            'patterns_without_groups' => $withoutGroups,
            'patterns_without_sizes' => $withoutSizes,
            'has_strength' => $hasStrength,
            'strength_classes' => $strengthClasses,
            'strength_students' => $strengthStudents,
            'has_sales' => $hasSales,
            'quota_lines_count' => count($want),
            'can_plan' => $canPlan,
            'missing' => array_column($issues, 'message'),
            'issues' => $issues,
            'wearer_mismatches' => $wearerMismatches,
            'wearer_missing' => $wearerMissing,
            'class_range_warnings' => $classRangeWarnings,
            'fabric_mismatches' => $fabricMismatches,
            'uniform_coverage' => $coverage,
            'warnings' => $advisoryWarnings,
        ];
    }

    /**
     * Rebuild the quota lines of a plan being prepared (the plan row locked by the caller). A line keeps its
     * adjustment and reason while its class group and size are still in the plan. A line that is no longer in the
     * plan's patterns is dropped, unless an approved revision or a job card already counts it (it then stays at 0).
     */
    public static function calculate(int $planId): void
    {
        $plan = self::plan($planId);
        $formula = Database::fetch('SELECT * FROM planning_formulas WHERE id = ?', [(int)$plan['formula_id']]);
        if (!$formula) throw AppException::businessRule('The plan\'s formula no longer exists. Choose another.');
        $season = (string)$plan['season'];
        $schoolId = (int)$plan['school_id'];

        $strength = self::strengthMap($schoolId, $season);
        $patternRows = Database::fetchAll('SELECT pp.*, pt.item_id FROM plan_patterns pp JOIN patterns pt ON pt.id = pp.pattern_id WHERE pp.plan_id = ? ORDER BY pp.priority, pp.id', [$planId]);
        if (!$patternRows && $plan['status'] === 'draft' && (int)$plan['revision'] === 0) {
            foreach (self::defaultPatterns($schoolId, $season) as $dp) {
                Database::execute(
                    'INSERT INTO plan_patterns (plan_id, pattern_id, sets, buffer_pct, growth_pct, extra_qty, priority) VALUES (?, ?, ?, ?, ?, ?, ?)',
                    [$planId, $dp['pattern_id'], $dp['sets'], $dp['buffer_pct'], $dp['growth_pct'], $dp['extra_qty'], $dp['priority']]
                );
            }
            $patternRows = Database::fetchAll('SELECT pp.*, pt.item_id FROM plan_patterns pp JOIN patterns pt ON pt.id = pp.pattern_id WHERE pp.plan_id = ? ORDER BY pp.priority, pp.id', [$planId]);
        }
        $want = self::buildQuotaLines($patternRows, $strength, self::uniformWithEnded($schoolId, $season));

        // Last season's sales per size, shared between the lines that wear the size in proportion to their students.
        $vids = array_values(array_unique(array_map(fn($w) => $w['variant_id'], $want)));
        [$system, $imported, $importedByPattern, $systemByPattern, $returnedKeys] = self::history($plan, $vids);
        $studentsByVariant = [];
        $studentsByVariantPattern = [];
        $linesByVariant = [];
        foreach ($want as $k => $w) {
            $studentsByVariant[$w['variant_id']] = ($studentsByVariant[$w['variant_id']] ?? 0) + $w['students'];
            $studentsByVariantPattern[$w['variant_id'] . '|' . $w['pattern_id']] = ($studentsByVariantPattern[$w['variant_id'] . '|' . $w['pattern_id']] ?? 0) + $w['students'];
            $linesByVariant[$w['variant_id']][] = $k;
        }
        foreach ($want as $k => &$w) {
            $vid = $w['variant_id'];
            $pid = $w['pattern_id'];
            $n = count($linesByVariant[$vid]);
            $common = ($system[$vid] ?? 0) + ($imported[$vid] ?? 0);
            $tot = $studentsByVariant[$vid] ?? 0;
            $part = $tot > 0 ? $w['students'] / $tot : 1 / $n;
            $ownSys = $systemByPattern[$vid . '|' . $pid] ?? 0;
            $ownImp = $importedByPattern[$vid . '|' . $pid] ?? 0;
            $own = $ownSys + $ownImp;
            $totP = $studentsByVariantPattern[$vid . '|' . $pid] ?? 0;
            $samePattern = count(array_filter($linesByVariant[$vid], fn($kk) => $want[$kk]['pattern_id'] === $pid));
            $partP = $totP > 0 ? $w['students'] / $totP : 1 / max(1, $samePattern);
            $w['last_year'] = round($common * $part + $own * $partP, 3);
            $w['history_note'] = [];
            $sysShown = ($system[$vid] ?? 0) + $ownSys;
            $impShown = ($imported[$vid] ?? 0) + $ownImp;
            if ($sysShown > 0) {
                $netTag = (!empty($returnedKeys['v:' . $vid]) || !empty($returnedKeys['vp:' . $vid . '|' . $pid])) ? ' (net of returns)' : '';
                $w['history_note'][] = 'this system ' . Stock::fmt($sysShown) . $netTag;
            }
            if ($impShown > 0) $w['history_note'][] = 'imported ' . Stock::fmt($impShown);
            if ($n > 1 && $common > 0) $w['history_note'][] = 'shared with ' . ($n - 1) . ' other class group' . ($n > 2 ? 's' : '') . ' by strength';
        }
        unset($w);

        // Shares within each group, then the formula.
        $groupTotals = [];
        foreach ($want as $w) $groupTotals[$w['group_id']] = ($groupTotals[$w['group_id']] ?? 0) + $w['last_year'];
        // Last year's sales decide the size mix only when they are a fair sample of what the group needs now. A few stray
        // sales would otherwise put the whole class into the sizes that happened to sell.
        $minHistory = Settings::num('size_history_min_pct', 30) / 100;
        $more = self::extraFactor($plan, $strength);
        $existing = [];
        foreach (Database::fetchAll('SELECT * FROM plan_lines WHERE plan_id = ? FOR UPDATE', [$planId]) as $l) $existing[(int)$l['group_id'] . '|' . (int)$l['variant_id']] = $l;
        $sort = 0;
        foreach ($want as $k => $w) {
            $pp = $w['pp'];
            $gt = $groupTotals[$w['group_id']];
            $buyers = $w['students'] * $more * $w['buy_pct'] / 100;
            $need = $buyers * (float)$pp['sets'];
            $useHistory = $gt > 0 && ($need <= 0 || $gt >= $need * $minHistory);
            $share = $useHistory ? $w['last_year'] / $gt : 1 / max(1, $w['group_sizes']);
            if ($w['group_sizes'] > 1 && $w['students'] > 0) {
                $name = self::patternName($w['pattern_id']) . ", {$w['group_label']}";
                if ($gt > 0 && !$useHistory) {
                    $w['notes'][] = "$name: only " . Stock::fmt($gt) . ' sold last year for ' . Stock::fmt($need) . ' needed now, too few to know the sizes. The sizes are split evenly; adjust them if you know better.';
                } elseif ($gt <= 0) {
                    $w['notes'][] = "$name: no sales last year, so the sizes are split evenly. Adjust them if you know better.";
                } elseif ($w['last_year'] <= 0) {
                    $w['notes'][] = "$name, size " . Database::value('SELECT size FROM item_variants WHERE id = ?', [$w['variant_id']]) . ': none sold last year, so the size mix gives it none. Adjust it if students need this size.';
                }
            }
            if ($more > 1 && $w['students'] > 0) $w['notes'][] = 'Worked out for ' . number_format((int)$plan['extra_students']) . ' students more than the strength, spread over all classes.';
            if ($w['buy_pct'] < 100 && $w['students'] > 0) $w['notes'][] = self::patternName($w['pattern_id']) . ', ' . $w['group_label'] . ': ' . Stock::fmt($w['buy_pct']) . ' of 100 students buy it (the school\'s uniform list), so ' . Stock::fmt(ceil($buyers)) . ' of ' . number_format($w['students']) . ' are counted.';
            $vars = [
                'students' => $buyers, 'sets' => (float)$pp['sets'], 'share' => $share, 'last_year' => $w['last_year'], 'group_last_year' => round($gt, 3),
                'sizes' => $w['group_sizes'], 'buffer_pct' => (float)($pp['buffer_pct'] ?? $plan['buffer_pct']), 'growth_pct' => (float)($pp['growth_pct'] ?? $plan['growth_pct']),
                'extra' => (float)($pp['extra_qty'] ?? $plan['extra_qty']),
            ];
            try {
                $raw = PlanFormula::evaluate((string)$formula['expression'], $vars);
                $err = null;
            } catch (InvalidArgumentException $e) {
                $raw = 0.0;
                $err = $e->getMessage();
            }
            $qty = (float)max(0, ceil(round($raw, 6)));
            $calc = ['formula' => $formula['expression'], 'formula_name' => $formula['name'], 'values' => ['share' => round($share, 6)] + $vars, 'raw' => round($raw, 4), 'result' => $qty, 'error' => $err, 'history' => $w['history_note'], 'wearer_note' => $w['wearer_note'] ?? null, 'notes' => $w['notes'], 'buy_pct' => $w['buy_pct']];
            $row = [
                'pattern_id' => $w['pattern_id'], 'gender' => $w['gender'], 'item_id' => $w['item_id'], 'students' => $w['students'], 'last_year' => $w['last_year'],
                'share' => round($share, 6), 'calc' => json_encode($calc, JSON_UNESCAPED_UNICODE), 'proposed_qty' => $qty, 'sort' => $sort++,
            ];
            if (isset($existing[$k])) {
                Database::update('plan_lines', $row, ['id' => (int)$existing[$k]['id']]);
                unset($existing[$k]);
            } else {
                Database::insert('plan_lines', $row + ['plan_id' => $planId, 'group_id' => $w['group_id'], 'variant_id' => $w['variant_id']]);
            }
        }
        foreach ($existing as $l) {
            if ((float)$l['approved_qty'] > 0 || (float)$l['released_qty'] > 0) {
                $calc = ['formula' => $formula['expression'], 'values' => null, 'raw' => 0, 'result' => 0, 'error' => null, 'history' => ['no longer in the plan\'s patterns']];
                Database::update('plan_lines', ['proposed_qty' => 0, 'adjusted_qty' => null, 'calc' => json_encode($calc)], ['id' => (int)$l['id']]);
            } else {
                Database::execute('DELETE FROM plan_line_fabrics WHERE plan_line_id = ?', [(int)$l['id']]);
                Database::execute('DELETE FROM plan_lines WHERE id = ?', [(int)$l['id']]);
            }
        }
        Database::execute('UPDATE school_production_plans SET calculated_at = NOW() WHERE id = ?', [$planId]);
        // A plan never approved shows what stock and fabric its quota would take; a revision keeps the figures in force.
        if ((int)$plan['revision'] === 0) {
            self::allocateStock($planId, false);
            self::computeFabric($planId);
            self::recordStockCount($planId);
        }
    }

    /**
     * Pieces of each size the school bought last season: this system's orders and counter bills in the plan's window
     * (net of sales returns and preserving pattern_id when recorded), plus imported sales of the plan's history season.
     * @return array{0: array<int,float>, 1: array<int,float>, 2: array<string,float>, 3: array<string,float>, 4: array<string,bool>}
     */
    public static function history(array $plan, array $variantIds): array
    {
        if (!$variantIds) return [[], [], [], [], []];
        $school = (int)$plan['school_id'];
        $ph = Database::placeholders($variantIds);
        $from = $plan['history_from'] ?? null;
        $to = $plan['history_to'] ?? null;
        $system = [];
        $systemByPattern = [];
        $returnedKeys = [];
        if ($from && $to) {
            foreach (Database::fetchAll(
                "SELECT sl.variant_id, sl.pattern_id,
                        SUM(GREATEST(sl.qty - GREATEST(sl.returned_qty, COALESCE((
                            SELECT SUM(srl.qty) FROM sales_return_lines srl
                            JOIN sales_returns sr ON sr.id = srl.return_id
                            JOIN dispatch_lines dl ON dl.id = srl.source_line_id
                            WHERE sr.source_type = 'dispatch' AND dl.so_line_id = sl.id
                        ), 0)), 0)) AS q,
                        SUM(GREATEST(sl.returned_qty, COALESCE((
                            SELECT SUM(srl.qty) FROM sales_return_lines srl
                            JOIN sales_returns sr ON sr.id = srl.return_id
                            JOIN dispatch_lines dl ON dl.id = srl.source_line_id
                            WHERE sr.source_type = 'dispatch' AND dl.so_line_id = sl.id
                        ), 0))) AS ret_q
                   FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id
                  WHERE so.school_id = ? AND so.status NOT IN ('draft','cancelled') AND so.order_date BETWEEN ? AND ? AND sl.variant_id IN ($ph)
                  GROUP BY sl.variant_id, sl.pattern_id",
                array_merge([$school, $from, $to], $variantIds)
            ) as $r) {
                $vid = (int)$r['variant_id'];
                if ($r['pattern_id'] === null) {
                    $system[$vid] = ($system[$vid] ?? 0.0) + (float)$r['q'];
                    if ((float)$r['ret_q'] > 0) $returnedKeys['v:' . $vid] = true;
                } else {
                    $k = $vid . '|' . (int)$r['pattern_id'];
                    $systemByPattern[$k] = ($systemByPattern[$k] ?? 0.0) + (float)$r['q'];
                    if ((float)$r['ret_q'] > 0) $returnedKeys['vp:' . $k] = true;
                }
            }
            foreach (Database::fetchAll(
                "SELECT pl.variant_id, pl.pattern_id,
                        SUM(GREATEST(pl.qty - GREATEST(pl.returned_qty, COALESCE((
                            SELECT SUM(srl.qty) FROM sales_return_lines srl
                            JOIN sales_returns sr ON sr.id = srl.return_id
                            WHERE sr.source_type = 'pos_bill' AND srl.source_line_id = pl.id
                        ), 0)), 0)) AS q,
                        SUM(GREATEST(pl.returned_qty, COALESCE((
                            SELECT SUM(srl.qty) FROM sales_return_lines srl
                            JOIN sales_returns sr ON sr.id = srl.return_id
                            WHERE sr.source_type = 'pos_bill' AND srl.source_line_id = pl.id
                        ), 0))) AS ret_q
                   FROM pos_bill_lines pl JOIN pos_bills b ON b.id = pl.bill_id
                  WHERE b.school_id = ? AND b.status <> 'void' AND b.billed_at >= ? AND b.billed_at < ? + INTERVAL 1 DAY AND pl.variant_id IN ($ph)
                  GROUP BY pl.variant_id, pl.pattern_id",
                array_merge([$school, $from, $to], $variantIds)
            ) as $r) {
                $vid = (int)$r['variant_id'];
                if ($r['pattern_id'] === null) {
                    $system[$vid] = ($system[$vid] ?? 0.0) + (float)$r['q'];
                    if ((float)$r['ret_q'] > 0) $returnedKeys['v:' . $vid] = true;
                } else {
                    $k = $vid . '|' . (int)$r['pattern_id'];
                    $systemByPattern[$k] = ($systemByPattern[$k] ?? 0.0) + (float)$r['q'];
                    if ((float)$r['ret_q'] > 0) $returnedKeys['vp:' . $k] = true;
                }
            }
        }
        $imported = [];
        $byPattern = [];
        if (($plan['history_season'] ?? '') !== '' && $plan['history_season'] !== null) {
            foreach (Database::fetchAll("SELECT variant_id, pattern_id, SUM(qty) AS q FROM sales_history WHERE school_id = ? AND season = ? AND variant_id IN ($ph) GROUP BY variant_id, pattern_id",
                array_merge([$school, $plan['history_season']], $variantIds)) as $r) {
                if ($r['pattern_id'] === null) $imported[(int)$r['variant_id']] = (float)$r['q'];
                else $byPattern[(int)$r['variant_id'] . '|' . (int)$r['pattern_id']] = (float)$r['q'];
            }
        }
        return [$system, $imported, $byPattern, $systemByPattern, $returnedKeys];
    }

    /** The quantity a line stands at: approved once in force; while being prepared, the adjustment else the proposal. */
    public static function workingQty(array $line, bool $approved): float
    {
        if ($approved) return (float)$line['approved_qty'];
        return $line['adjusted_qty'] !== null ? (float)$line['adjusted_qty'] : (float)$line['proposed_qty'];
    }

    // ── §4.2 Finished stock ────────────────────────────────────────────────

    /**
     * Count available finished stock for the plan's lines and work out what is to make. Available = on hand − reserved
     * + preparation (being labelled) + on the way, wherever the card counts it (countedBuckets), plus what the school
     * already has this season (servedByVariant), less what other plans in force have counted, less the pieces this plan's own
     * job cards made: first where they were received, and once they have left there, wherever they went (A1-8).
     * Quarantine (QC) is never counted.
     * $write: replace the plan's allocation rows (approval, recheck); otherwise only the line figures (a preview).
     */
    public static function allocateStock(int $planId, bool $write): void
    {
        $plan = self::plan($planId);
        $approved = $write;
        $lines = self::lines($planId);
        $served = self::servedByVariant($plan, array_values(array_unique(array_map(fn($l) => (int)$l['variant_id'], $lines))));
        $completedByLoc = self::completedByVariantLocation($planId);
        $completedLines = self::completedByLine($planId);
        $itemIds = array_values(array_unique(array_map(fn($l) => (int)$l['item_id'], $lines)));
        $needsLabelByItem = [];
        if ($itemIds) {
            foreach (Database::fetchAll('SELECT id, needs_labelling FROM items WHERE id IN (' . Database::placeholders($itemIds) . ')', $itemIds) as $ir) {
                $needsLabelByItem[(int)$ir['id']] = (bool)(int)$ir['needs_labelling'];
            }
        }
        $lost = $approved ? self::lostByVariant($plan, $lines) : [];
        $pool = [];
        $lastLineOfVariant = [];
        foreach ($lines as $l) $lastLineOfVariant[(int)$l['variant_id']] = (int)$l['id'];
        if ($write) Database::execute('DELETE FROM plan_stock_allocations WHERE plan_id = ?', [$planId]);
        foreach ($lines as $l) {
            $vid = (int)$l['variant_id'];
            if (!isset($pool[$vid])) {
                $buckets = self::countedBuckets($plan, $vid);
                $locs = array_keys($buckets);
                $others = self::claims($plan, $vid);
                $needsLabel = $needsLabelByItem[(int)$l['item_id']] ?? false;
                $locPool = [];
                $ownLeft = 0.0;
                foreach ($locs as $loc) {
                    $ready = $buckets[$loc]['ready'] ?? 0.0;
                    $prep = $buckets[$loc]['preparation'] ?? 0.0;
                    // Subtract pieces this plan's own work cards received AT THIS LOCATION ONLY (A1-8).
                    $own = $completedByLoc[$vid][$loc] ?? 0.0;
                    unset($completedByLoc[$vid][$loc]);
                    if ($own > 0) {
                        if ($needsLabel) {
                            $t = min($prep, $own);
                            $prep = round($prep - $t, 3);
                            $own = round($own - $t, 3);
                            $t = min($ready, $own);
                            $ready = round($ready - $t, 3);
                            $own = round($own - $t, 3);
                        } else {
                            $t = min($ready, $own);
                            $ready = round($ready - $t, 3);
                            $own = round($own - $t, 3);
                            $t = min($prep, $own);
                            $prep = round($prep - $t, 3);
                            $own = round($own - $t, 3);
                        }
                    }
                    $ownLeft = round($ownLeft + $own, 3);
                    $locPool[$loc] = ['ready' => max(0.0, $ready), 'prep' => max(0.0, $prep)];
                }
                // Made pieces received at a place not counted: those no longer there have moved on too.
                foreach ($completedByLoc[$vid] ?? [] as $loc => $made) {
                    $there = self::stockBucketsByLocation($vid, [$loc])[$loc];
                    $ownLeft = round($ownLeft + max(0.0, $made - $there['ready'] - $there['preparation'] - $there['quarantine']), 3);
                }
                $given = $served[$vid] ?? 0.0;
                $t = min($given, $ownLeft);
                $served[$vid] = round($given - $t, 3);
                $ownLeft = round($ownLeft - $t, 3);
                foreach ($locPool as &$lp) {
                    foreach (['ready', 'prep'] as $k) {
                        $t = min($lp[$k], $ownLeft);
                        $lp[$k] = round($lp[$k] - $t, 3);
                        $ownLeft = round($ownLeft - $t, 3);
                    }
                }
                unset($lp);
                // What belongs to other cards in force: stock they counted and pieces made for them that are not sold yet, wherever it
                // lies now. First where it was put, then anywhere this card counts (it may have been moved).
                foreach ($others as $c) {
                    $left = $c['qty'];
                    foreach ($c['at'] as $loc) {
                        if (isset($locPool[$loc])) continue;
                        $b = self::stockBucketsByLocation($vid, [$loc])[$loc];
                        $left = max(0.0, round($left - $b['ready'] - $b['preparation'], 3));   // still there, and not counted by this card
                    }
                    foreach (array_unique(array_merge($c['at'], array_keys($locPool))) as $loc) {
                        if (!isset($locPool[$loc])) continue;
                        foreach (['ready', 'prep'] as $k) {
                            $t = min($locPool[$loc][$k], $left);
                            $locPool[$loc][$k] = round($locPool[$loc][$k] - $t, 3);
                            $left = round($left - $t, 3);
                        }
                    }
                }
                $pool[$vid] = $locPool;
            }
            $qty = self::workingQty($l, $approved);
            $target = max(0.0, $qty - max((float)$l['released_qty'], $completedLines[(int)$l['id']] ?? 0));
            $fromServed = min($target, $served[$vid] ?? 0.0);
            $served[$vid] = round(($served[$vid] ?? 0.0) - $fromServed, 3);
            $target = round($target - $fromServed, 3);
            $avail = 0.0;
            foreach ($pool[$vid] as $lp) $avail = round($avail + $lp['ready'] + $lp['prep'], 3);
            $take = min($target, $avail);
            $left = $take;
            $takePrep = 0.0;
            foreach ($pool[$vid] as $loc => &$lp) {
                if ($left <= 0) break;
                $locTot = round($lp['ready'] + $lp['prep'], 3);
                if ($locTot <= 0) continue;
                $tReady = min($lp['ready'], $left);
                $lp['ready'] = round($lp['ready'] - $tReady, 3);
                $left = round($left - $tReady, 3);
                $tPrep = 0.0;
                if ($left > 0 && $lp['prep'] > 0) {
                    $tPrep = min($lp['prep'], $left);
                    $lp['prep'] = round($lp['prep'] - $tPrep, 3);
                    $left = round($left - $tPrep, 3);
                    $takePrep = round($takePrep + $tPrep, 3);
                }
                $tLoc = round($tReady + $tPrep, 3);
                if ($write && $tLoc > 0) {
                    Database::insert('plan_stock_allocations', ['plan_id' => $planId, 'plan_line_id' => (int)$l['id'], 'variant_id' => $vid, 'location_id' => $loc, 'qty' => $tLoc]);
                }
            }
            unset($lp);
            $after = 0.0;
            foreach ($pool[$vid] as $lp) $after = round($after + $lp['ready'] + $lp['prep'], 3);
            Database::update('plan_lines', [
                'stock_available' => $avail, 'stock_allocated' => round($take + $fromServed, 3), 'stock_served' => $fromServed, 'stock_preparation' => round($takePrep, 3),
                'to_make' => round(max(0.0, $qty - $take - $fromServed), 3),
                'surplus' => $lastLineOfVariant[$vid] === (int)$l['id'] ? $after : 0,
                'lost_qty' => $lastLineOfVariant[$vid] === (int)$l['id'] ? ($lost[$vid] ?? 0) : 0,
            ], ['id' => (int)$l['id']]);
        }
    }

    /** @return array<int, array{ready:float, preparation:float, quarantine:float}> location id => buckets */
    public static function stockBucketsByLocation(int $variantId, array $locIds): array
    {
        $out = [];
        foreach ($locIds as $loc) $out[(int)$loc] = ['ready' => 0.0, 'preparation' => 0.0, 'quarantine' => 0.0];
        if (!$locIds) return $out;
        foreach (Database::fetchAll(
            // Held only until the logo is done: they are made all the same.
            'SELECT location_id, SUM(on_hand) - SUM(reserved) + SUM(in_transit) + COALESCE((SELECT lp.qty FROM logo_pending lp WHERE lp.variant_id = stock_balances.variant_id AND lp.location_id = stock_balances.location_id), 0) AS ready_q, SUM(preparation) AS prep_q, SUM(quarantine) AS quar_q
               FROM stock_balances
              WHERE variant_id = ? AND location_id IN (' . Database::placeholders($locIds) . ')
              GROUP BY location_id',
            array_merge([$variantId], $locIds)
        ) as $r) {
            $out[(int)$r['location_id']] = [
                'ready' => max(0.0, round((float)$r['ready_q'], 3)),
                'preparation' => max(0.0, round((float)$r['prep_q'], 3)),
                'quarantine' => max(0.0, round((float)$r['quar_q'], 3)),
            ];
        }
        return $out;
    }

    /** @return array<int,float> location id => free (on hand − reserved + preparation, never below 0) */
    public static function freeByLocation(int $variantId, array $locIds): array
    {
        $out = [];
        foreach (self::stockBucketsByLocation($variantId, $locIds) as $loc => $b) {
            $out[$loc] = round($b['ready'] + $b['preparation'], 3);
        }
        return $out;
    }

    /** @return array<int,float> variant id => total quarantine pieces at $locIds */
    public static function quarantineByVariant(array $variantIds, array $locIds): array
    {
        if (!$variantIds || !$locIds) return [];
        $vids = array_values(array_unique(array_map('intval', $variantIds)));
        $lids = array_values(array_unique(array_map('intval', $locIds)));
        $out = [];
        foreach (Database::fetchAll(
            'SELECT variant_id, COALESCE(SUM(quarantine), 0) AS q FROM stock_balances
              WHERE variant_id IN (' . Database::placeholders($vids) . ') AND location_id IN (' . Database::placeholders($lids) . ')
              GROUP BY variant_id',
            array_merge($vids, $lids)
        ) as $r) {
            $q = round(max(0.0, (float)$r['q']), 3);
            if ($q > 0) $out[(int)$r['variant_id']] = $q;
        }
        return $out;
    }

    /**
     * What other cards in force have a right to of a size: stock they counted plus pieces made for them, less what their own
     * schools have taken since. Two schools may wear the same shirt, and next season's card must not live on this season's.
     * @return list<array{qty: float, at: int[], plan_no: string}>
     */
    public static function claims(array $plan, int $variantId): array
    {
        $out = [];
        foreach (Database::fetchAll('SELECT DISTINCT p.* FROM school_production_plans p JOIN plan_lines l ON l.plan_id = p.id WHERE l.variant_id = ? AND p.id <> ? AND ' . self::IN_FORCE, [$variantId, (int)$plan['id']]) as $o) {
            $oid = (int)$o['id'];
            $counted = Database::fetchAll('SELECT location_id, SUM(qty) AS q FROM plan_stock_allocations WHERE plan_id = ? AND variant_id = ? GROUP BY location_id', [$oid, $variantId]);
            $made = self::completedByVariantLocation($oid)[$variantId] ?? [];
            $servedSince = max(0.0, (self::servedByVariant($o, [$variantId])[$variantId] ?? 0.0) - (float)Database::value('SELECT COALESCE(SUM(stock_served), 0) FROM plan_lines WHERE plan_id = ? AND variant_id = ?', [$oid, $variantId]));
            $q = round(array_sum(array_column($counted, 'q')) + array_sum($made) - $servedSince, 3);
            if ($q > 0) $out[] = ['qty' => $q, 'at' => array_values(array_unique(array_merge(array_map('intval', array_column($counted, 'location_id')), array_keys($made), array_keys(self::movedOut($o, $variantId))))), 'plan_no' => (string)$o['plan_no']];
        }
        return $out;
    }

    /**
     * Pieces made for the card that are nowhere any more and did not go to its school: written off, lost on the way, sold to
     * others, spoiled at the logo unit. They have to be made again. @return array<int,float> variant id => pieces
     */
    public static function lostByVariant(array $plan, array $lines): array
    {
        $out = [];
        $made = self::completedByVariantLocation((int)$plan['id']);
        if (!$made) return [];
        $served = self::servedByVariant($plan, array_keys($made));
        foreach ($made as $vid => $byLoc) {
            $fromStock = array_sum(array_map(fn($l) => (int)$l['variant_id'] === $vid ? (float)$l['stock_served'] : 0.0, $lines));
            $there = (float)Database::value('SELECT COALESCE(SUM(on_hand + in_transit + preparation + quarantine), 0) FROM stock_balances WHERE variant_id = ?', [$vid]);
            $others = array_sum(array_column(self::claims($plan, $vid), 'qty'));
            $gone = round(array_sum($byLoc) - max(0.0, ($served[$vid] ?? 0.0) - $fromStock) - max(0.0, $there - $others), 3);
            if ($gone > 0.0005) $out[$vid] = $gone;
        }
        return $out;
    }

    /** @return array<int,float> location id => pieces other plans in force have counted */
    public static function otherAllocations(int $planId, int $variantId): array
    {
        $out = [];
        foreach (Database::fetchAll('SELECT a.location_id, SUM(a.qty) AS q FROM plan_stock_allocations a JOIN school_production_plans p ON p.id = a.plan_id
                                      WHERE a.variant_id = ? AND a.plan_id <> ? AND ' . self::IN_FORCE . ' GROUP BY a.location_id', [$variantId, $planId]) as $r) $out[(int)$r['location_id']] = (float)$r['q'];
        return $out;
    }

    /** Pieces this plan's job cards have made, per size and receipt location (A1-8). @return array<int, array<int, float>> */
    public static function completedByVariantLocation(int $planId): array
    {
        $out = [];
        foreach (Database::fetchAll(
            "SELECT wl.variant_id, w.receipt_location_id, SUM(wl.good_qty) AS q
               FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id
              WHERE w.plan_id = ? AND w.status <> 'cancelled' AND wl.good_qty > 0
              GROUP BY wl.variant_id, w.receipt_location_id",
            [$planId]
        ) as $r) {
            $out[(int)$r['variant_id']][(int)$r['receipt_location_id']] = (float)$r['q'];
        }
        return $out;
    }

    /**
     * SJ-2: Cheap fingerprint of everything this card's stock/fabric count depends on:
     * garment stock at stockLocations (including preparation & reserved), fabric stock at warehouses,
     * holds & competing plans' holds/allocations, and (for drafts only) active BOMs.
     */
    public static function stockFingerprint(array $plan, ?array $lines = null): string
    {
        $planId = (int)$plan['id'];
        $lines ??= self::lines($planId);
        $stockLocs = self::stockLocations($plan);
        $warehouses = self::fabricPlaces();
        $garmentVids = array_values(array_unique(array_map(fn($l) => (int)$l['variant_id'], $lines)));
        $itemIds = array_values(array_unique(array_map(fn($l) => (int)$l['item_id'], $lines)));
        $fabricVids = array_values(array_unique(array_filter(array_merge(
            array_map(fn($l) => $l['fabric_variant_id'] !== null ? (int)$l['fabric_variant_id'] : 0, $lines),
            array_map('intval', Database::fetchColumn('SELECT fabric_variant_id FROM plan_fabrics WHERE plan_id = ?', [$planId]))
        ))));
        sort($garmentVids);
        sort($itemIds);
        sort($fabricVids);
        sort($stockLocs);
        sort($warehouses);

        $served = self::servedByVariant($plan, $garmentVids);
        ksort($served);
        $moved = [];
        foreach ($garmentVids as $vid) $moved[$vid] = self::movedOut($plan, $vid);
        $parts = ['s:' . json_encode($served), 'm:' . json_encode($moved)];
        if ($garmentVids && $stockLocs) {
            $vph = Database::placeholders($garmentVids);
            $lph = Database::placeholders($stockLocs);
            $gm = Database::value("SELECT COALESCE(MAX(id), 0) FROM stock_movements WHERE variant_id IN ($vph) AND location_id IN ($lph)", array_merge($garmentVids, $stockLocs));
            $gb = Database::fetch("SELECT COALESCE(SUM(on_hand),0) AS oh, COALESCE(SUM(reserved),0) AS rs, COALESCE(SUM(preparation),0) AS pr FROM stock_balances WHERE variant_id IN ($vph) AND location_id IN ($lph)", array_merge($garmentVids, $stockLocs));
            $oa = Database::value("SELECT COALESCE(SUM(a.qty),0) FROM plan_stock_allocations a JOIN school_production_plans p ON p.id = a.plan_id WHERE a.variant_id IN ($vph) AND a.plan_id <> ? AND " . self::IN_FORCE, array_merge($garmentVids, [$planId]));
            $parts[] = 'g:' . (int)$gm . ':' . round((float)$gb['oh'], 3) . ':' . round((float)$gb['rs'], 3) . ':' . round((float)$gb['pr'], 3) . ':' . round((float)$oa, 3);
        }
        if ($fabricVids && $warehouses) {
            $fph = Database::placeholders($fabricVids);
            $wph = Database::placeholders($warehouses);
            $fm = Database::value("SELECT COALESCE(MAX(id), 0) FROM stock_movements WHERE variant_id IN ($fph) AND location_id IN ($wph)", array_merge($fabricVids, $warehouses));
            $fb = Database::fetch("SELECT COALESCE(SUM(on_hand),0) AS oh, COALESCE(SUM(reserved),0) AS rs FROM stock_balances WHERE variant_id IN ($fph) AND location_id IN ($wph)", array_merge($fabricVids, $warehouses));
            $oh = Database::value("SELECT COALESCE(SUM(h.metres),0) FROM plan_fabric_holds h JOIN school_production_plans p ON p.id = h.plan_id WHERE h.fabric_variant_id IN ($fph) AND h.plan_id <> ? AND " . self::IN_FORCE, array_merge($fabricVids, [$planId]));
            $parts[] = 'f:' . (int)$fm . ':' . round((float)$fb['oh'], 3) . ':' . round((float)$fb['rs'], 3) . ':' . round((float)$oh, 3);
        }
        $ownHold = Database::fetch('SELECT COALESCE(SUM(metres),0) AS m, COUNT(*) AS c FROM plan_fabric_holds WHERE plan_id = ?', [$planId]);
        $parts[] = 'h:' . round((float)$ownHold['m'], 3) . ':' . (int)$ownHold['c'];

        // Draft cards (revision = 0) track active BOMs (all fabric components); approved cards keep their approved BOM snapshot.
        if ((int)$plan['revision'] === 0 && $itemIds) {
            $iph = Database::placeholders($itemIds);
            $bomSig = (string)(Database::value(
                "SELECT GROUP_CONCAT(CONCAT(id, ':', version_no, ':', component_no, ':', input_variant_id, ':', metres_per_pc, ':', wastage_pct, ':', wastage_included) ORDER BY id SEPARATOR ',')
                   FROM boms WHERE output_item_id IN ($iph) AND status = 'active'",
                $itemIds
            ) ?? '');
            $parts[] = 'b:' . $bomSig;
        }
        return substr(sha1(implode('|', $parts)), 0, 32);
    }

    /** Store the latest stock fingerprint and timestamp on the plan row. */
    public static function recordStockCount(int $planId): string
    {
        $plan = self::plan($planId);
        $fp = self::stockFingerprint($plan);
        Database::execute('UPDATE school_production_plans SET stock_fingerprint = ?, stock_counted_at = NOW() WHERE id = ?', [$fp, $planId]);
        return $fp;
    }

    /** @return array<int,float> plan line id => good pieces received on its job cards */
    public static function completedByLine(int $planId): array
    {
        $out = [];
        foreach (Database::fetchAll("SELECT wl.plan_line_id, SUM(wl.good_qty) AS q FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id
                                      WHERE w.plan_id = ? AND w.status <> 'cancelled' AND wl.plan_line_id IS NOT NULL GROUP BY wl.plan_line_id", [$planId]) as $r) $out[(int)$r['plan_line_id']] = (float)$r['q'];
        return $out;
    }

    /** Extra good output of an unplanned size also covers that size's quota; never release it again. */
    public static function pendingQty(array $line, float $completed): float
    {
        return round(max(0.0, (float)$line['to_make'] + (float)($line['lost_qty'] ?? 0) - max((float)$line['released_qty'], $completed)), 3);
    }

    // ── §4.3 Fabric ────────────────────────────────────────────────────────

    /**
     * All fabric components (1..3) stored for each line of a plan, keyed by plan_line_id.
     * Falls back to plan_lines.fabric_variant_id when a legacy line has no plan_line_fabrics rows yet.
     * @return array<int, list<array{component_no:int, component:?string, fabric_variant_id:int, bom_id:?int, metres_per_pc:float, required_m:float}>>
     */
    public static function lineFabrics(int $planId, ?array $lines = null): array
    {
        $out = [];
        foreach (Database::fetchAll(
            'SELECT plan_line_id, component_no, component, fabric_variant_id, bom_id, metres_per_pc, required_m
               FROM plan_line_fabrics WHERE plan_id = ? ORDER BY plan_line_id, component_no',
            [$planId]
        ) as $r) {
            $out[(int)$r['plan_line_id']][] = [
                'component_no' => (int)$r['component_no'],
                'component' => $r['component'],
                'fabric_variant_id' => (int)$r['fabric_variant_id'],
                'bom_id' => $r['bom_id'] !== null ? (int)$r['bom_id'] : null,
                'metres_per_pc' => (float)$r['metres_per_pc'],
                'required_m' => (float)$r['required_m'],
            ];
        }
        if ($lines !== null) {
            foreach ($lines as $l) {
                $lid = (int)$l['id'];
                if (empty($out[$lid]) && $l['fabric_variant_id'] !== null) {
                    $out[$lid] = [[
                        'component_no' => 1,
                        'component' => null,
                        'fabric_variant_id' => (int)$l['fabric_variant_id'],
                        'bom_id' => $l['bom_id'] !== null ? (int)$l['bom_id'] : null,
                        'metres_per_pc' => (float)($l['metres_per_pc'] ?? 0),
                        'required_m' => (float)($l['required_m'] ?? 0),
                    ]];
                }
            }
        }
        return $out;
    }

    /**
     * Metres per piece and fabric for every line and every standard component (1..3 for multi-fabric cut kits):
     * the pattern's standard for the size or its size group, the batch slab for the pattern's pieces to make,
     * wastage unless already included, and the plan's fabrics: lines are combined only where the fabric is the same.
     * A fabric row no longer needed stays (at 0) while it holds fabric or has a purchase order / requisition.
     */
    public static function computeFabric(int $planId, bool $refreshStandards = false): void
    {
        $plan = self::plan($planId);
        $school = (int)$plan['school_id'];
        $lines = self::lines($planId);
        $existingByLine = self::lineFabrics($planId, $lines);
        $batch = [];
        foreach ($lines as $l) $batch[(int)$l['pattern_id']] = ($batch[(int)$l['pattern_id']] ?? 0) + (float)$l['to_make'];
        $need = [];
        foreach ($lines as $l) {
            $lid = (int)$l['id'];
            $size = $l['size'] !== null && $l['size'] !== '' ? (string)$l['size'] : null;
            $boms = [];
            if ((int)$plan['revision'] > 0 && !$refreshStandards && !empty($existingByLine[$lid])) {
                foreach ($existingByLine[$lid] as $ex) {
                    if ($ex['bom_id']) {
                        $b = Database::fetch('SELECT * FROM boms WHERE id = ?', [$ex['bom_id']]);
                        if ($b) $boms[(int)$ex['component_no']] = $b;
                    }
                }
            }
            if (!$boms) {
                for ($cno = 1; $cno <= 3; $cno++) {
                    $b = BomController::activeFor((int)$l['item_id'], $size, $school, (int)$l['pattern_id'], $cno);
                    if ($b) $boms[$cno] = $b;
                }
            }
            Database::execute('DELETE FROM plan_line_fabrics WHERE plan_line_id = ?', [$lid]);
            if (!$boms) {
                Database::update('plan_lines', ['fabric_variant_id' => null, 'bom_id' => null, 'metres_per_pc' => null, 'required_m' => 0], ['id' => $lid]);
                continue;
            }
            $primary = null;
            foreach ($boms as $cno => $bom) {
                $per = round(BomController::metresFor($bom, (int)round($batch[(int)$l['pattern_id']])) * (1 + BomController::effectiveWastage($bom) / 100), 4);
                $req = round((float)$l['to_make'] * $per, 3);
                $fid = (int)$bom['input_variant_id'];
                Database::insert('plan_line_fabrics', [
                    'plan_id' => $planId,
                    'plan_line_id' => $lid,
                    'component_no' => (int)$cno,
                    'component' => $bom['component'] ?? null,
                    'fabric_variant_id' => $fid,
                    'bom_id' => (int)$bom['id'],
                    'metres_per_pc' => $per,
                    'required_m' => $req,
                ]);
                $need[$fid] = round(($need[$fid] ?? 0) + $req, 3);
                if ($primary === null || (int)$cno === 1) {
                    $primary = ['fabric_variant_id' => $fid, 'bom_id' => (int)$bom['id'], 'metres_per_pc' => $per, 'required_m' => $req];
                }
            }
            Database::update('plan_lines', $primary, ['id' => $lid]);
        }
        foreach ($need as $fid => $m) {
            Database::execute('INSERT INTO plan_fabrics (plan_id, fabric_variant_id, required_m) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE required_m = VALUES(required_m)', [$planId, $fid, $m]);
        }
        foreach (Database::fetchAll('SELECT id, fabric_variant_id FROM plan_fabrics WHERE plan_id = ?', [$planId]) as $f) {
            if (isset($need[(int)$f['fabric_variant_id']])) continue;
            $busy = Database::value('SELECT 1 FROM plan_fabric_holds WHERE plan_fabric_id = ? AND metres > 0 UNION SELECT 1 FROM purchase_order_lines WHERE plan_fabric_id = ? UNION SELECT 1 FROM purchase_requisition_lines WHERE plan_fabric_id = ? LIMIT 1', [(int)$f['id'], (int)$f['id'], (int)$f['id']]);
            if ($busy) Database::execute('UPDATE plan_fabrics SET required_m = 0 WHERE id = ?', [(int)$f['id']]);
            else Database::execute('DELETE FROM plan_fabrics WHERE id = ?', [(int)$f['id']]);
        }
    }

    // ── §4.4 Fabric in hand, open POs, purchase ────────────────────────────

    /** Unrounded metres still to release for each fabric across all standard components (1..3), using the approved line rates. */
    private static function pendingFabric(array $lines, array $completed, ?int $planId = null): array
    {
        $pid = $planId ?? ($lines ? (int)$lines[0]['plan_id'] : 0);
        $byLine = $pid > 0 ? self::lineFabrics($pid, $lines) : [];
        $pending = [];
        foreach ($lines as $l) {
            $lid = (int)$l['id'];
            $qty = self::pendingQty($l, $completed[$lid] ?? 0);
            $comps = $byLine[$lid] ?? ($l['fabric_variant_id'] !== null ? [['fabric_variant_id' => (int)$l['fabric_variant_id'], 'metres_per_pc' => (float)$l['metres_per_pc']]] : []);
            foreach ($comps as $comp) {
                $fid = (int)$comp['fabric_variant_id'];
                $pending[$fid] = ($pending[$fid] ?? 0.0) + $qty * (float)$comp['metres_per_pc'];
            }
        }
        return $pending;
    }

    /** Reserve exactly the decrease in pending metres at the stock ledger's precision. */
    private static function releaseMetres(float $before, float $after): float
    {
        return round(round($before, 3) - round($after, 3), 3);
    }

    /**
     * Each fabric of the plan: required, still to release, held in hand, reserved / issued for its job cards, on its
     * POs (ordered, received, still to come), still to purchase, and other open POs of the same fabric it could count.
     */
    public static function fabricStatus(int $planId): array
    {
        $out = [];
        $pending = self::pendingFabric(self::lines($planId), self::completedByLine($planId));
        foreach (Database::fetchAll('SELECT f.*, s.name AS supplier_name, pl.name AS po_location_name FROM plan_fabrics f LEFT JOIN parties s ON s.id = f.supplier_id LEFT JOIN locations pl ON pl.id = f.po_location_id
                                      WHERE f.plan_id = ? ORDER BY f.id', [$planId]) as $f) {
            $fid = (int)$f['fabric_variant_id'];
            $holds = Cast::rows(Database::fetchAll('SELECT h.location_id, l.name AS location_name, h.metres FROM plan_fabric_holds h JOIN locations l ON l.id = h.location_id WHERE h.plan_fabric_id = ? AND h.metres > 0 ORDER BY h.location_id', [(int)$f['id']]), ['metres'], [], ['location_id']);
            $recordedHeld = round(array_sum(array_column($holds, 'metres')), 3);
            // A count or transfer elsewhere may have changed physical stock since this hold was recorded.
            // Reading a card must show what is usable now without writing to the stock ledger on GET.
            foreach ($holds as &$hold) {
                $hold['recorded_m'] = $hold['metres'];
                $hold['metres'] = min($hold['metres'], self::freeForPlan($planId, $fid, $hold['location_id']));
            }
            unset($hold);
            $held = round(array_sum(array_column($holds, 'metres')), 3);
            $res = Database::fetch("SELECT COALESCE(SUM(r.open_qty),0) AS open_q FROM wo_reservations r JOIN work_orders w ON w.id = r.wo_id WHERE w.plan_id = ? AND r.variant_id = ? AND r.kind = 'fabric'", [$planId, $fid]);
            $issued = (float)Database::value("SELECT COALESCE(SUM(i.metres),0) FROM wo_issues i JOIN work_orders w ON w.id = i.wo_id WHERE w.plan_id = ? AND w.status <> 'cancelled' AND i.variant_id = ? AND i.kind = 'fabric'", [$planId, $fid]);
            $released = (float)Database::value("SELECT COALESCE(SUM(planned_metres),0) FROM work_orders WHERE plan_id = ? AND fabric_variant_id = ? AND status <> 'cancelled'", [$planId, $fid]);
            $secondaryReleased = (float)Database::value(
                'SELECT COALESCE(SUM(l.released_qty * plf.metres_per_pc), 0)
                   FROM plan_line_fabrics plf JOIN plan_lines l ON l.id = plf.plan_line_id
                  WHERE plf.plan_id = ? AND plf.fabric_variant_id = ? AND plf.component_no > 1',
                [$planId, $fid]
            );
            $released = round($released + $secondaryReleased, 3);
            $pos = Cast::rows(Database::fetchAll("SELECT pl.id AS po_line_id, p.id AS po_id, p.po_no, p.status, p.expected_date, s.name AS supplier_name, pl.qty, pl.received_qty, pl.rate,
                       IF(p.status IN " . self::OPEN_PO . ", GREATEST(pl.qty - pl.received_qty, 0), 0) AS open_qty
                  FROM purchase_order_lines pl JOIN purchase_orders p ON p.id = pl.po_id JOIN parties s ON s.id = p.supplier_id WHERE pl.plan_fabric_id = ? ORDER BY p.id", [(int)$f['id']]),
                ['qty', 'received_qty', 'rate', 'open_qty'], [], ['po_line_id', 'po_id']);
            $onOrder = round(array_sum(array_column($pos, 'open_qty')), 3);
            $received = round(array_sum(array_column($pos, 'received_qty')), 3);
            $reqs = Cast::rows(Database::fetchAll(
                "SELECT x.id AS req_line_id, r.id AS req_id, r.req_no, r.status, r.needed_by, x.qty, x.ordered_qty, x.closed_qty, x.covered_qty,
                        IF(r.status IN ('pending_approval','approved','part_converted'), GREATEST(x.qty - x.ordered_qty - x.closed_qty - x.covered_qty, 0), 0) AS open_qty
                   FROM purchase_requisition_lines x
                   JOIN purchase_requisitions r ON r.id = x.requisition_id
                  WHERE x.plan_fabric_id = ? AND r.status <> 'cancelled'
                  ORDER BY r.id",
                [(int)$f['id']]
            ), ['qty', 'ordered_qty', 'closed_qty', 'covered_qty', 'open_qty'], [], ['req_line_id', 'req_id']);
            $onRequisition = round(array_sum(array_column($reqs, 'open_qty')), 3);
            $pend = round($pending[$fid] ?? 0, 3);
            $others = Cast::rows(Database::fetchAll("SELECT pl.id AS po_line_id, p.id AS po_id, p.po_no, p.status, p.expected_date, s.name AS supplier_name, GREATEST(pl.qty - pl.received_qty, 0) AS open_qty
                  FROM purchase_order_lines pl JOIN purchase_orders p ON p.id = pl.po_id JOIN parties s ON s.id = p.supplier_id
                 WHERE pl.variant_id = ? AND pl.plan_fabric_id IS NULL AND p.status IN ('ordered','part_received') AND pl.qty > pl.received_qty ORDER BY p.expected_date, p.id LIMIT 10", [$fid]),
                ['open_qty'], [], ['po_line_id', 'po_id']);
            $free = 0.0;
            foreach (self::fabricPlaces() as $loc) { $available = self::freeForPlan($planId, $fid, $loc); $free += max(0.0, $available - self::ownHold($planId, $fid, $loc)); }
            $v = Stock::variant($fid);
            $overM = round(max(0.0, $held + $onRequisition + $onOrder - $pend), 3);
            $out[] = [
                'id' => (int)$f['id'], 'fabric_variant_id' => $fid, 'label' => $v['label'], 'sku' => $v['variant_sku'],
                'required_m' => (float)$f['required_m'], 'released_m' => round($released, 3), 'pending_m' => $pend, 'held_m' => $held, 'held_recorded_m' => $recordedHeld, 'holds' => $holds,
                'reserved_m' => round((float)$res['open_q'], 3), 'issued_m' => round($issued, 3),
                'on_requisition_m' => $onRequisition, 'requisitions' => $reqs,
                'on_order_m' => $onOrder, 'received_m' => $received, 'to_purchase_m' => round(max(0.0, $pend - $held - $onOrder - $onRequisition), 3),
                'over_ordered_m' => $overM > 0.5 ? $overM : 0.0,
                'free_unheld_m' => round(max(0.0, $free), 3),
                'supplier_id' => $f['supplier_id'] !== null ? (int)$f['supplier_id'] : null, 'supplier_name' => $f['supplier_name'], 'rate' => $f['rate'] !== null ? (float)$f['rate'] : null,
                'po_location_id' => $f['po_location_id'] !== null ? (int)$f['po_location_id'] : null, 'po_location_name' => $f['po_location_name'], 'expected_date' => $f['expected_date'],
                'pos' => $pos, 'other_open_pos' => $others,
            ];
        }
        return $out;
    }

    /** Fabric free for this plan at a location: on hand − reserved, less what other plans in force hold there. */
    public static function freeForPlan(int $planId, int $fabricId, int $locationId): float
    {
        $t = Stock::totals($fabricId, $locationId);
        $others = (float)Database::value('SELECT COALESCE(SUM(h.metres),0) FROM plan_fabric_holds h JOIN school_production_plans p ON p.id = h.plan_id
                                           WHERE h.fabric_variant_id = ? AND h.location_id = ? AND h.plan_id <> ? AND ' . self::IN_FORCE, [$fabricId, $locationId, $planId]);
        $committed = Stock::location($locationId)['type'] === 'unit' ? WoReservations::committedAt($fabricId, $locationId) : 0.0;
        return round(max(0.0, $t['available'] - $others - $committed), 3);
    }

    private static function ownHold(int $planId, int $fabricId, int $locationId): float
    {
        return (float)(Database::value('SELECT metres FROM plan_fabric_holds WHERE plan_id = ? AND fabric_variant_id = ? AND location_id = ?', [$planId, $fabricId, $locationId]) ?? 0);
    }

    /**
     * Hold fabric in hand for what the plan still has to release: top up from the warehouses, then the units, where it is free (not
     * reserved, not held by another plan in force), trim what is more than needed or no longer there.
     */
    public static function refreshHolds(int $planId): void
    {
        $locs = self::fabricPlaces();
        $fabricIds = Database::fetchColumn('SELECT fabric_variant_id FROM plan_fabrics WHERE plan_id = ? ORDER BY fabric_variant_id', [$planId]);
        foreach ($fabricIds as $fid) foreach ($locs as $loc) WoReservations::lockStock((int)$fid, $loc);
        foreach (self::fabricStatus($planId) as $f) {
            $fid = $f['fabric_variant_id'];
            $hold = [];
            foreach (Database::fetchAll('SELECT location_id, metres FROM plan_fabric_holds WHERE plan_fabric_id = ? FOR UPDATE', [$f['id']]) as $h) $hold[(int)$h['location_id']] = (float)$h['metres'];
            // What is no longer free at a location cannot stay held there.
            foreach ($hold as $loc => $m) $hold[$loc] = min($m, self::freeForPlan($planId, $fid, $loc));
            $need = round($f['pending_m'] - array_sum($hold), 3);
            if ($need < 0) {
                foreach (array_reverse(array_keys($hold), true) as $loc) {
                    if ($need >= 0) break;
                    $cut = min($hold[$loc], -$need);
                    $hold[$loc] = round($hold[$loc] - $cut, 3);
                    $need = round($need + $cut, 3);
                }
            } elseif ($need > 0) {
                $order = array_unique(array_merge(array_keys(array_filter($hold, fn($m) => $m > 0)), $locs));
                foreach ($order as $loc) {
                    if ($need <= 0) break;
                    $room = round(self::freeForPlan($planId, $fid, $loc) - ($hold[$loc] ?? 0), 3);
                    if ($room <= 0) continue;
                    $t = min($room, $need);
                    $hold[$loc] = round(($hold[$loc] ?? 0) + $t, 3);
                    $need = round($need - $t, 3);
                }
            }
            foreach ($hold as $loc => $m) self::setHold($planId, $f['id'], $fid, $loc, $m);
        }
    }

    private static function setHold(int $planId, int $planFabricId, int $fabricId, int $locationId, float $metres): void
    {
        $metres = round(max(0.0, $metres), 3);
        if ($metres <= 0) {
            Database::execute('DELETE FROM plan_fabric_holds WHERE plan_fabric_id = ? AND location_id = ?', [$planFabricId, $locationId]);
            return;
        }
        Database::execute('INSERT INTO plan_fabric_holds (plan_id, plan_fabric_id, fabric_variant_id, location_id, metres) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE metres = VALUES(metres)',
            [$planId, $planFabricId, $fabricId, $locationId, $metres]);
    }

    private static function addHold(int $planId, int $fabricId, int $locationId, float $delta): void
    {
        $f = Database::fetch('SELECT id FROM plan_fabrics WHERE plan_id = ? AND fabric_variant_id = ?', [$planId, $fabricId]);
        if (!$f) return;
        self::setHold($planId, (int)$f['id'], $fabricId, $locationId, self::ownHold($planId, $fabricId, $locationId) + $delta);
    }

    /** Resolve the effective purchase rate and GST rate for a supplier + variant. @return array{0:float, 1:float} */
    private static function resolvePurchaseRate(int $supplierId, int $variantId, ?float $explicitRate): array
    {
        $known = PurchaseRates::forVariant($supplierId, $variantId)['suggested'];
        $item = Database::fetch('SELECT i.tax_rate, i.base_rate FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?', [$variantId]);
        $rate = $explicitRate !== null ? $explicitRate : ($known['rate'] ?? ($item['base_rate'] !== null ? (float)$item['base_rate'] : 0.0));
        $tax = (float)($known['tax_rate'] ?? $item['tax_rate'] ?? 0);
        return [(float)$rate, $tax];
    }

    /** Create one draft PO for a single (supplier, delivery location) group, shared by generatePurchase / purchaseTrims / purchaseItems. */
    private static function createDraftPo(Request $request, array $plan, int $supplierId, int $locationId, ?string $expectedDate, array $poLines, string $notes): array
    {
        $poId = PurchaseController::createDraft($request, [
            'supplier_id' => $supplierId,
            'location_id' => $locationId,
            'expected_date' => $expectedDate,
            'notes' => $notes,
        ], $poLines);
        $po = Database::fetch(
            'SELECT po.id, po.po_no, po.status, po.total, s.name AS supplier_name
               FROM purchase_orders po
               JOIN parties s ON s.id = po.supplier_id
              WHERE po.id = ?',
            [$poId]
        );
        return [
            'id' => $poId,
            'po_no' => (string)$po['po_no'],
            'status' => (string)$po['status'],
            'total' => round((float)$po['total'], 2),
            'supplier_name' => (string)$po['supplier_name'],
        ];
    }

    /**
     * Draft purchase orders for the fabric still to buy, one per supplier and delivery place, each line linked to its plan fabric.
     * Manufacturing always creates drafts; the user confirms and places each PO on the PO page.
     * @return array<int, array{id:int, po_no:string, status:string, total:float, supplier_name:string}>
     */
    public static function generatePurchase(Request $request, int $planId, bool $asApproved = false): array
    {
        $plan = self::plan($planId);
        self::refreshHolds($planId);
        $byGroup = [];
        $defaultLoc = self::warehouses()[0] ?? null;
        foreach (self::fabricStatus($planId) as $f) {
            if ($f['to_purchase_m'] <= 0 || !$f['supplier_id']) continue;
            $loc = $f['po_location_id'] ?? $defaultLoc;
            if (!$loc) throw AppException::businessRule('There is no active warehouse to deliver the fabric to.');
            $key = $f['supplier_id'] . '|' . $loc;
            $byGroup[$key]['supplier_id'] = (int)$f['supplier_id'];
            $byGroup[$key]['location_id'] = (int)$loc;
            $byGroup[$key]['fabrics'][] = $f;
        }
        $made = [];
        foreach ($byGroup as $g) {
            $sid = $g['supplier_id'];
            $loc = $g['location_id'];
            $fabrics = $g['fabrics'];
            $lines = [];
            foreach ($fabrics as $f) {
                [$rate, $tax] = self::resolvePurchaseRate($sid, $f['fabric_variant_id'], $f['rate']);
                $lines[] = [
                    'variant_id' => $f['fabric_variant_id'],
                    'qty' => $f['to_purchase_m'],
                    'rate' => $rate,
                    'tax_rate' => $tax,
                    'plan_fabric_id' => $f['id'],
                ];
            }
            $expected = array_filter(array_column($fabrics, 'expected_date'));
            $made[] = self::createDraftPo(
                $request,
                $plan,
                $sid,
                $loc,
                $expected ? min($expected) : null,
                $lines,
                'Fabric for school job card ' . $plan['plan_no']
            );
        }
        return $made;
    }

    // ── Approval ───────────────────────────────────────────────────────────

    /** The approval was given (Approvals::decide, inside its transaction). */
    public static function onApproved(Request $request, array $row): void
    {
        $id = (int)$row['ref_id'];
        $plan = self::plan($id, true);
        if ($plan['status'] !== 'pending_approval') throw AppException::invalidState('The plan is no longer waiting for approval.');
        $lines = self::lines($id, true);
        foreach ($lines as $l) {
            $q = self::workingQty($l, false);
            // What is already on work cards cannot be unmade: it is the least the card can say (the extra pieces are warned about).
            $q = max($q, (float)$l['released_qty']);
            Database::update('plan_lines', ['approved_qty' => $q], ['id' => (int)$l['id']]);
        }
        $revision = (int)$plan['revision'] + 1;
        $uid = (int)$request->user['user_id'];
        Database::update('school_production_plans', [
            'status' => 'approved', 'revision' => $revision, 'approved_by' => $uid, 'approved_at' => date('Y-m-d H:i:s'), 'reject_note' => null, 'version' => (int)$plan['version'] + 1,
        ], ['id' => $id]);
        self::allocateStock($id, true);
        self::computeFabric($id, true);
        self::refreshHolds($id);
        self::refreshTrimHolds($id);
        self::recordStockCount($id);
        $pos = self::generatePurchase($request, $id, true);
        $fresh = self::lines($id);
        Database::insert('plan_revisions', [
            'plan_id' => $id, 'revision' => $revision, 'reason' => $plan['revision_reason'], 'inputs' => json_encode(self::inputsSnapshot(self::plan($id)), JSON_UNESCAPED_UNICODE),
            'lines' => json_encode(array_map(fn($l) => [
                'id' => (int)$l['id'], 'pattern_id' => (int)$l['pattern_id'], 'pattern' => $l['pattern_name'], 'group_id' => (int)$l['group_id'], 'group' => $l['group_label'],
                'gender' => $l['gender'], 'variant_id' => (int)$l['variant_id'], 'size' => $l['size'], 'students' => (int)$l['students'], 'last_year' => (float)$l['last_year'],
                'proposed' => (float)$l['proposed_qty'], 'adjusted' => $l['adjusted_qty'] !== null ? (float)$l['adjusted_qty'] : null, 'reason' => $l['adjust_reason'],
                'approved' => (float)$l['approved_qty'], 'stock' => (float)$l['stock_allocated'], 'to_make' => (float)$l['to_make'], 'metres' => (float)$l['required_m'],
                'calc' => $l['calc'] ? json_decode((string)$l['calc'], true) : null,
            ], $fresh), JSON_UNESCAPED_UNICODE),
            'total_qty' => array_sum(array_map(fn($l) => (float)$l['approved_qty'], $fresh)),
            'created_by' => $plan['submitted_by'], 'approved_by' => $uid,
        ]);
        Database::execute('UPDATE school_production_plans SET revision_reason = NULL WHERE id = ?', [$id]);
        Audit::log($request, 'production_plan_approved', 'school_production_plans', $id, null, ['revision' => $revision, 'pos' => array_column($pos, 'po_no')]);
    }

    public static function onRejected(Request $request, array $row): void
    {
        $id = (int)$row['ref_id'];
        $plan = self::plan($id, true);
        if ($plan['status'] !== 'pending_approval') return;
        $note = Database::value('SELECT decision_note FROM approval_requests WHERE id = ?', [(int)$row['id']]);
        Database::update('school_production_plans', ['status' => 'draft', 'reject_note' => $note, 'approval_id' => null, 'version' => (int)$plan['version'] + 1], ['id' => $id]);
        Audit::log($request, 'production_plan_rejected', 'school_production_plans', $id, null, ['note' => $note]);
    }

    /** What the quota was worked out from: formula, parameters, strength, sales. Kept with every approved revision. */
    public static function inputsSnapshot(array $plan): array
    {
        $f = Database::fetch('SELECT name, expression FROM planning_formulas WHERE id = ?', [(int)$plan['formula_id']]);
        return [
            'season' => $plan['season'], 'formula' => $f, 'buffer_pct' => (float)$plan['buffer_pct'], 'growth_pct' => (float)$plan['growth_pct'], 'extra_qty' => (float)$plan['extra_qty'],
            'history' => ['season' => $plan['history_season'], 'from' => $plan['history_from'], 'to' => $plan['history_to']],
            'stock_locations' => self::stockLocations($plan),
            'patterns' => Cast::rows(Database::fetchAll('SELECT pp.pattern_id, p.code, p.name, pp.sets, pp.buffer_pct, pp.growth_pct, pp.extra_qty, pp.priority FROM plan_patterns pp JOIN patterns p ON p.id = pp.pattern_id WHERE pp.plan_id = ? ORDER BY pp.priority, pp.id', [(int)$plan['id']]),
                ['sets', 'buffer_pct', 'growth_pct', 'extra_qty'], [], ['pattern_id', 'priority']),
            'strength' => SchoolStrengthController::grid((int)$plan['school_id'], (string)$plan['season'])['rows'],
        ];
    }

    // ── §4.5 Release in stages ─────────────────────────────────────────────

    /**
     * What can be released now from $sourceId: lines in order (pattern priority, then size), whole garments, each
     * limited by the fabric free for the plan there and by the trims free there — the scarcest material decides.
     * Uses the standard's metres before any batch slab, so the job cards it makes never need more than suggested.
     */
    public static function suggest(int $planId, int $sourceId): array
    {
        $plan = self::plan($planId);
        $completed = self::completedByLine($planId);
        $defaultUnits = self::defaultUnits($planId);
        $defaultRates = self::defaultJobRates($planId);
        $sourceName = Stock::location($sourceId)['name'];
        $fabricLeft = [];
        $trimLeft = [];
        $out = [];
        $school = (int)$plan['school_id'];
        $lines = self::lines($planId);
        $lineFabrics = self::lineFabrics($planId, $lines);
        $fabricPending = self::pendingFabric($lines, $completed, $planId);
        foreach ($lines as $l) {
            $lid = (int)$l['id'];
            $pending = self::pendingQty($l, $completed[$lid] ?? 0);
            $pid = (int)$l['pattern_id'];
            $row = ['plan_line_id' => $lid, 'pattern_id' => $pid, 'default_unit_location_id' => $defaultUnits[$pid] ?? null, 'default_job_rate' => $defaultRates[$pid] ?? null, 'pending' => $pending, 'suggested' => 0.0, 'limited_by' => null, 'limited_detail' => null, 'metres_per_pc' => null];
            if ($pending <= 0) { $out[] = $row; continue; }
            $size = $l['size'] !== null && $l['size'] !== '' ? (string)$l['size'] : null;
            $comps = [];
            if (!empty($lineFabrics[$lid])) {
                foreach ($lineFabrics[$lid] as $lf) {
                    $comps[] = [
                        'component_no' => $lf['component_no'],
                        'component' => $lf['component'],
                        'fabric_variant_id' => $lf['fabric_variant_id'],
                        'metres_per_pc' => $lf['metres_per_pc'],
                        'from_line' => true,
                    ];
                }
            } else {
                for ($cno = 1; $cno <= 3; $cno++) {
                    // Component 1 of an approved card keeps its approved standard and per-piece metres; a small staged
                    // release must not silently change the approved material calculation.
                    $approved = $cno === 1 && (int)$plan['revision'] > 0 && $l['bom_id'];
                    $b = $approved ? Database::fetch('SELECT * FROM boms WHERE id = ?', [(int)$l['bom_id']])
                        : BomController::activeFor((int)$l['item_id'], $size, $school, $pid ?: null, $cno);
                    if (!$b) continue;
                    $fixed = $cno === 1 && $l['metres_per_pc'] !== null;
                    $comps[] = [
                        'component_no' => $cno,
                        'component' => $b['component'] ?? null,
                        'fabric_variant_id' => (int)$b['input_variant_id'],
                        'metres_per_pc' => $fixed ? (float)$l['metres_per_pc'] : round((float)$b['metres_per_pc'] * (1 + BomController::effectiveWastage($b) / 100), 4),
                        'from_line' => $fixed,
                    ];
                }
            }
            if (!$comps) { $row['limited_by'] = 'no cutting standard'; $row['limited_detail'] = 'No active cutting standard for this size'; $out[] = $row; continue; }
            // Combine per-fabric consumption for this line across components (handles multi-fabric cut kits).
            $perByFab = [];
            foreach ($comps as $c) {
                $cfid = (int)$c['fabric_variant_id'];
                $perByFab[$cfid] = round(($perByFab[$cfid] ?? 0.0) + (float)$c['metres_per_pc'], 4);
                if (!$c['from_line']) {
                    $fabricPending[$cfid] = ($fabricPending[$cfid] ?? 0.0) + $pending * (float)$c['metres_per_pc'];
                }
            }
            $n = $pending;
            $limit = null;
            $limitDetail = null;
            foreach ($perByFab as $cfid => $cper) {
                $fabricLeft[$cfid] ??= self::freeForPlan($planId, $cfid, $sourceId);
                $before = $fabricPending[$cfid] ?? 0.0;
                $byFab = $cper > 0 ? floor(round($fabricLeft[$cfid] / $cper, 6)) : $pending;
                if ($byFab < $pending && self::releaseMetres($before, $before - ($byFab + 1) * $cper) <= $fabricLeft[$cfid]) $byFab++;
                if ($byFab < $n) {
                    $n = $byFab;
                    $limit = 'fabric';
                    $limitDetail = sprintf('%s: %s m free at %s (%s m/pc)', Stock::variant($cfid)['label'], Stock::fmt(max(0.0, $fabricLeft[$cfid])), $sourceName, Stock::fmt($cper));
                }
            }
            $trims = BomController::trimsFor((int)$l['item_id'], $size, $school, $pid ?: null);
            foreach ($trims as $t) {
                $tv = $t['trim_variant_id'];
                $trimLeft[$tv] ??= self::freeTrimForPlan($planId, $tv, $sourceId);
                $byTrim = $t['qty_per_piece'] > 0 ? floor(round($trimLeft[$tv] / $t['qty_per_piece'], 6)) : $n;
                if ($byTrim < $n) {
                    $n = $byTrim;
                    $limit = $t['label'];
                    $limitDetail = sprintf('%s: %s free for this plan at %s (%s/pc)', $t['label'], Stock::fmt(max(0.0, $trimLeft[$tv])), $sourceName, Stock::fmt((float)$t['qty_per_piece']));
                }
            }
            $n = max(0.0, $n);
            foreach ($perByFab as $cfid => $cper) {
                $before = $fabricPending[$cfid] ?? 0.0;
                $fabricPending[$cfid] = $before - $n * $cper;
                $fabricLeft[$cfid] = round($fabricLeft[$cfid] - self::releaseMetres($before, $fabricPending[$cfid]), 3);
            }
            foreach ($trims as $t) $trimLeft[$t['trim_variant_id']] = round($trimLeft[$t['trim_variant_id']] - $n * $t['qty_per_piece'], 3);
            $primary = $comps[0];
            $out[] = [
                'suggested' => $n, 'limited_by' => $limit, 'limited_detail' => $limitDetail,
                'metres_per_pc' => (float)$primary['metres_per_pc'], 'fabric_variant_id' => (int)$primary['fabric_variant_id'],
                'fabrics' => array_map(fn($c) => ['component_no' => $c['component_no'], 'component' => $c['component'], 'fabric_variant_id' => $c['fabric_variant_id'], 'metres_per_pc' => $c['metres_per_pc']], $comps),
            ] + $row;
        }
        return $out;
    }

    /** GA1-19 (D-01): Default job-work rate per piece for each pattern in the plan from historical cards. */
    public static function defaultJobRates(int $planId): array
    {
        $plan = self::plan($planId);
        $schoolId = (int)$plan['school_id'];
        $out = [];
        foreach (Database::fetchAll('SELECT DISTINCT l.pattern_id, l.item_id FROM plan_lines l WHERE l.plan_id = ? ORDER BY l.pattern_id', [$planId]) as $p) {
            $pid = (int)$p['pattern_id'];
            $out[$pid] = Costing::lastJobRate((int)$p['item_id'], $schoolId, $pid);
        }
        return $out;
    }

    /** Active manufacturing / job-work units with their in-house vs outside work type. */
    public static function unitKinds(): array
    {
        $rows = Database::fetchAll("SELECT id, name, party_id FROM locations WHERE type = 'unit' AND is_active = 1 ORDER BY name");
        return array_map(fn($r) => [
            'id' => (int)$r['id'],
            'name' => $r['name'],
            'work_type' => $r['party_id'] ? 'job_work' : 'in_house',
            'party_id' => $r['party_id'] !== null ? (int)$r['party_id'] : null,
        ], $rows);
    }

    /** Trim free for this plan at a location: on hand − reserved, less what other plans in force hold there. */
    public static function freeTrimForPlan(int $planId, int $trimId, int $locationId): float
    {
        $t = Stock::totals($trimId, $locationId);
        $others = (float)Database::value(
            'SELECT COALESCE(SUM(h.qty),0) FROM plan_trim_holds h JOIN school_production_plans p ON p.id = h.plan_id
              WHERE h.trim_variant_id = ? AND h.location_id = ? AND h.plan_id <> ? AND ' . self::IN_FORCE,
            [$trimId, $locationId, $planId]
        );
        $committed = Stock::location($locationId)['type'] === 'unit' ? WoReservations::committedAt($trimId, $locationId) : 0.0;
        return round(max(0.0, $t['available'] - $others - $committed), 3);
    }

    private static function ownTrimHold(int $planId, int $trimId, int $locationId): float
    {
        return (float)(Database::value('SELECT qty FROM plan_trim_holds WHERE plan_id = ? AND trim_variant_id = ? AND location_id = ?', [$planId, $trimId, $locationId]) ?? 0);
    }

    private static function setTrimHold(int $planId, int $trimId, int $locationId, float $qty): void
    {
        $qty = round(max(0.0, $qty), 3);
        if ($qty <= 0) {
            Database::execute('DELETE FROM plan_trim_holds WHERE plan_id = ? AND trim_variant_id = ? AND location_id = ?', [$planId, $trimId, $locationId]);
            return;
        }
        Database::execute(
            'INSERT INTO plan_trim_holds (plan_id, trim_variant_id, location_id, qty) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE qty = VALUES(qty)',
            [$planId, $trimId, $locationId, $qty]
        );
    }

    private static function addTrimHold(int $planId, int $trimId, int $locationId, float $delta): void
    {
        self::setTrimHold($planId, $trimId, $locationId, self::ownTrimHold($planId, $trimId, $locationId) + $delta);
    }

    /** Compute required and pending trim quantities for one plan from its lines. @return array{required: array<int,float>, pending: array<int,float>} */
    private static function planTrimDemand(int $planId): array
    {
        $lines = self::lines($planId);
        if (!$lines) return ['required' => [], 'pending' => []];
        $schoolId = (int)Database::value('SELECT school_id FROM school_production_plans WHERE id = ?', [$planId]) ?: null;
        $completed = self::completedByLine($planId);
        $byItemToMake = [];
        $byItemPending = [];
        foreach ($lines as $l) {
            $itemId = (int)$l['item_id'];
            $pid = !empty($l['pattern_id']) ? (int)$l['pattern_id'] : 0;
            $key = $itemId . '|' . $pid;
            $size = $l['size'] !== null && $l['size'] !== '' ? (string)$l['size'] : null;
            $toMake = (float)$l['to_make'];
            $pend = self::pendingQty($l, $completed[(int)$l['id']] ?? 0);
            if ($toMake > 0) $byItemToMake[$key][] = ['size' => $size, 'qty' => $toMake];
            if ($pend > 0) $byItemPending[$key][] = ['size' => $size, 'qty' => $pend];
        }
        $reqTotal = [];
        $reqPending = [];
        foreach ($byItemToMake as $key => $itemLines) {
            [$itemId, $pid] = array_map('intval', explode('|', $key));
            foreach (BomController::trimRequirement($itemId, $itemLines, $schoolId, $pid ?: null) as $tv => $q) {
                $reqTotal[$tv] = ($reqTotal[$tv] ?? 0.0) + $q;
            }
        }
        foreach ($byItemPending as $key => $itemLines) {
            [$itemId, $pid] = array_map('intval', explode('|', $key));
            foreach (BomController::trimRequirement($itemId, $itemLines, $schoolId, $pid ?: null) as $tv => $q) {
                $reqPending[$tv] = ($reqPending[$tv] ?? 0.0) + $q;
            }
        }
        return ['required' => $reqTotal, 'pending' => $reqPending];
    }

    /** Hold free warehouse trims for what an in-force plan still has to release. */
    public static function refreshTrimHolds(int $planId): void
    {
        $plan = self::plan($planId);
        if ((int)$plan['revision'] === 0 || in_array($plan['status'], ['closed', 'cancelled'], true)) return;
        $locs = self::warehouses();
        $demand = self::planTrimDemand($planId)['pending'];
        $existingTrims = array_map('intval', Database::fetchColumn('SELECT DISTINCT trim_variant_id FROM plan_trim_holds WHERE plan_id = ?', [$planId]));
        $trimIds = array_values(array_unique(array_merge(array_keys($demand), $existingTrims)));
        sort($trimIds);
        foreach ($trimIds as $tv) foreach ($locs as $loc) WoReservations::lockStock($tv, $loc);
        foreach ($trimIds as $tv) {
            $v = Stock::variant($tv);
            $whole = $v['uom'] !== 'm';
            $pend = $whole ? (float)ceil(round($demand[$tv] ?? 0.0, 6)) : round($demand[$tv] ?? 0.0, 3);
            $hold = [];
            foreach (Database::fetchAll('SELECT location_id, qty FROM plan_trim_holds WHERE plan_id = ? AND trim_variant_id = ? FOR UPDATE', [$planId, $tv]) as $h) {
                $hold[(int)$h['location_id']] = (float)$h['qty'];
            }
            foreach ($hold as $loc => $q) $hold[$loc] = min($q, self::freeTrimForPlan($planId, $tv, $loc));
            $need = round($pend - array_sum($hold), 3);
            if ($need < 0) {
                foreach (array_reverse(array_keys($hold), true) as $loc) {
                    if ($need >= 0) break;
                    $cut = min($hold[$loc], -$need);
                    $hold[$loc] = round($hold[$loc] - $cut, 3);
                    $need = round($need + $cut, 3);
                }
            } elseif ($need > 0) {
                $order = array_unique(array_merge(array_keys(array_filter($hold, fn($q) => $q > 0)), $locs));
                foreach ($order as $loc) {
                    if ($need <= 0) break;
                    $room = round(self::freeTrimForPlan($planId, $tv, $loc) - ($hold[$loc] ?? 0), 3);
                    if ($room <= 0) continue;
                    $t = min($room, $need);
                    $hold[$loc] = round(($hold[$loc] ?? 0) + $t, 3);
                    $need = round($need - $t, 3);
                }
            }
            foreach ($hold as $loc => $q) self::setTrimHold($planId, $tv, $loc, $q);
        }
    }

    /** Trims came in on a PO line linked to a plan: hold them for that plan up to its pending need. */
    public static function onTrimReceived(int $planId, int $trimId, int $locationId, float $qty): void
    {
        if ($qty <= 0) return;
        $p = Database::fetch('SELECT id, status, revision FROM school_production_plans WHERE id = ?', [$planId]);
        if (!$p || (int)$p['revision'] === 0 || in_array($p['status'], ['closed', 'cancelled'], true)) return;
        $demand = self::planTrimDemand($planId)['pending'];
        $rawPend = $demand[$trimId] ?? 0.0;
        if ($rawPend <= 0) return;
        $v = Stock::variant($trimId);
        $pend = $v['uom'] !== 'm' ? (float)ceil(round($rawPend, 6)) : round($rawPend, 3);
        $held = (float)Database::value('SELECT COALESCE(SUM(qty), 0) FROM plan_trim_holds WHERE plan_id = ? AND trim_variant_id = ?', [$planId, $trimId]);
        $room = round($pend - $held, 3);
        $add = min($qty, max(0.0, $room), max(0.0, self::freeTrimForPlan($planId, $trimId, $locationId) - self::ownTrimHold($planId, $trimId, $locationId)));
        if ($add > 0) self::addTrimHold($planId, $trimId, $locationId, $add);
    }

    /** A receipt on a plan-linked trim PO line was cancelled: drop what it held for the plan. */
    public static function onTrimReceiptCancelled(int $planId, int $trimId, int $locationId, float $qty): void
    {
        if ($qty <= 0) return;
        $own = self::ownTrimHold($planId, $trimId, $locationId);
        if ($own > 0) self::addTrimHold($planId, $trimId, $locationId, -min($own, $qty));
    }

    /**
     * GA1-17 + AN-14: Trim BOM requirements, per-plan warehouse allocation, plan-linked vs generic PO/requisition
     * supply (allocated once oldest-in-force-plan first), distinguishing draft, awaiting approval, and usable supply.
     */
    public static function trimStatus(int $planId): array
    {
        $demand = self::planTrimDemand($planId);
        $reqTotal = $demand['required'];
        $reqPending = $demand['pending'];
        $trimIds = array_values(array_unique(array_merge(array_keys($reqTotal), array_keys($reqPending))));
        foreach (Database::fetchColumn("SELECT DISTINCT r.variant_id FROM wo_reservations r JOIN work_orders w ON w.id = r.wo_id WHERE w.plan_id = ? AND w.status <> 'cancelled' AND r.kind = 'trim'", [$planId]) as $tv) {
            if (!in_array((int)$tv, $trimIds, true)) $trimIds[] = (int)$tv;
        }
        if (!$trimIds) return [];

        // All in-force plans ordered oldest-first so shared warehouse trims and generic supply are allocated once.
        $inForceIds = array_map('intval', Database::fetchColumn(
            "SELECT id FROM school_production_plans
              WHERE revision > 0 AND status NOT IN ('closed','cancelled')
              ORDER BY COALESCE(approved_at, created_at) ASC, id ASC"
        ));
        $isCurrentInForce = in_array($planId, $inForceIds, true);
        $allocOrder = $isCurrentInForce ? $inForceIds : array_merge($inForceIds, [$planId]);

        // Pending trim demand for each plan in $allocOrder (for $trimIds only).
        $pendingByPlan = [];
        $pendingByPlan[$planId] = $reqPending;
        $otherPlanIds = array_values(array_filter($inForceIds, fn($pid) => $pid !== $planId));
        if ($otherPlanIds) {
            $trimPh = Database::placeholders($trimIds);
            $trimItemIds = array_map('intval', Database::fetchColumn(
                "SELECT DISTINCT output_item_id FROM bom_trims WHERE trim_variant_id IN ($trimPh) AND is_active = 1",
                $trimIds
            ));
            if ($trimItemIds) {
                $opPh = Database::placeholders($otherPlanIds);
                $itPh = Database::placeholders($trimItemIds);
                $otherLines = Database::fetchAll(
                    "SELECT l.id, l.plan_id, l.item_id, l.to_make, l.released_qty, v.size
                       FROM plan_lines l JOIN item_variants v ON v.id = l.variant_id
                      WHERE l.plan_id IN ($opPh) AND l.item_id IN ($itPh) AND l.to_make > 0",
                    array_merge($otherPlanIds, $trimItemIds)
                );
                // Each other plan's pending trims, worked out the same way as this plan's (school and pattern scope).
                foreach (array_unique(array_map(fn($ol) => (int)$ol['plan_id'], $otherLines)) as $opId) {
                    foreach (self::planTrimDemand($opId)['pending'] as $tv => $q) {
                        if (in_array($tv, $trimIds, true)) {
                            $pendingByPlan[$opId][$tv] = ($pendingByPlan[$opId][$tv] ?? 0.0) + $q;
                        }
                    }
                }
            }
        }

        $warehouses = self::warehouses();
        $whNames = [];
        foreach ($warehouses as $locId) $whNames[$locId] = Stock::location($locId)['name'];

        // Preload explicit trim holds for all in-force plans on $trimIds.
        $explicitHolds = [];
        if ($inForceIds) {
            $hp = array_merge($inForceIds, $trimIds);
            foreach (Database::fetchAll(
                'SELECT plan_id, trim_variant_id, location_id, qty FROM plan_trim_holds
                  WHERE plan_id IN (' . Database::placeholders($inForceIds) . ') AND trim_variant_id IN (' . Database::placeholders($trimIds) . ') AND qty > 0',
                $hp
            ) as $hr) {
                $explicitHolds[(int)$hr['trim_variant_id']][(int)$hr['plan_id']][(int)$hr['location_id']] = (float)$hr['qty'];
            }
        }

        $out = [];
        foreach ($trimIds as $tv) {
            $v = Stock::variant($tv);
            $whole = $v['uom'] !== 'm';
            $roundQty = fn(float $q): float => $whole ? (float)ceil(round($q, 6)) : round($q, 3);
            $pendByP = [];
            foreach ($allocOrder as $p) {
                $pendByP[$p] = $roundQty($pendingByPlan[$p][$tv] ?? 0.0);
            }

            // 1. Allocate free warehouse stock once: explicit holds first, then unheld stock oldest-plan-first.
            $remWh = [];
            foreach ($warehouses as $locId) {
                $remWh[$locId] = Stock::available($tv, $locId);
            }
            $whAllocByP = [];
            $heldExplicitCur = 0.0;
            foreach ($inForceIds as $p) {
                foreach ($warehouses as $locId) {
                    $wantH = $explicitHolds[$tv][$p][$locId] ?? 0.0;
                    if ($wantH <= 0 || $remWh[$locId] <= 0) continue;
                    $take = round(min($wantH, $remWh[$locId]), 3);
                    if ($take <= 0) continue;
                    $whAllocByP[$p][$locId] = round(($whAllocByP[$p][$locId] ?? 0.0) + $take, 3);
                    $remWh[$locId] = round($remWh[$locId] - $take, 3);
                    if ($p === $planId) $heldExplicitCur = round($heldExplicitCur + $take, 3);
                }
            }
            foreach ($allocOrder as $p) {
                $already = round(array_sum($whAllocByP[$p] ?? []), 3);
                $need = round(max(0.0, ($pendByP[$p] ?? 0.0) - $already), 3);
                if ($need <= 0) continue;
                foreach ($warehouses as $locId) {
                    if ($need <= 0) break;
                    if ($remWh[$locId] <= 0) continue;
                    $take = round(min($need, $remWh[$locId]), 3);
                    if ($take <= 0) continue;
                    $whAllocByP[$p][$locId] = round(($whAllocByP[$p][$locId] ?? 0.0) + $take, 3);
                    $remWh[$locId] = round($remWh[$locId] - $take, 3);
                    $need = round($need - $take, 3);
                }
            }
            $freeUnheld = round(array_sum($remWh), 3);
            $freeWh = round(array_sum($whAllocByP[$planId] ?? []), 3);
            $byWh = [];
            foreach ($warehouses as $locId) {
                $q = round($whAllocByP[$planId][$locId] ?? 0.0, 3);
                if ($q > 0) {
                    $byWh[] = ['location_id' => $locId, 'location_name' => $whNames[$locId], 'qty' => $q];
                }
            }

            // 2. Load open PO lines and open requisition lines for this trim, split into plan-linked vs generic and by status.
            $poRows = Database::fetchAll(
                "SELECT pl.id AS po_line_id, p.id AS po_id, p.po_no, p.status,
                        COALESCE(pl.plan_id, pr.plan_id) AS linked_plan_id,
                        GREATEST(pl.qty - pl.received_qty - pl.rejected_qty, 0) AS open_qty
                   FROM purchase_order_lines pl
                   JOIN purchase_orders p ON p.id = pl.po_id
                   LEFT JOIN purchase_requisition_lines rl ON rl.id = pl.requisition_line_id
                   LEFT JOIN purchase_requisitions pr ON pr.id = rl.requisition_id
                  WHERE pl.variant_id = ?
                    AND p.status IN " . self::OPEN_PO . "
                    AND pl.qty > pl.received_qty + pl.rejected_qty
                  ORDER BY p.id ASC, pl.id ASC",
                [$tv]
            );
            $reqRows = Database::fetchAll(
                "SELECT x.id AS req_line_id, r.id AS req_id, r.req_no, r.status,
                        r.plan_id AS linked_plan_id,
                        GREATEST(x.qty - x.ordered_qty - x.closed_qty - x.covered_qty, 0) AS open_qty
                   FROM purchase_requisition_lines x
                   JOIN purchase_requisitions r ON r.id = x.requisition_id
                  WHERE x.variant_id = ?
                    AND r.status IN ('draft','pending_approval','approved','part_converted')
                    AND (x.qty - x.ordered_qty - x.closed_qty - x.covered_qty) > 0.0004
                  ORDER BY r.id ASC, x.id ASC",
                [$tv]
            );

            $ownPo = ['usable' => [], 'pending' => [], 'draft' => []];
            $genPo = ['usable' => [], 'pending' => [], 'draft' => []];
            $ownPoByP = [];
            foreach ($poRows as $pr) {
                $q = round((float)$pr['open_qty'], 3);
                if ($q <= 0) continue;
                $st = (string)$pr['status'];
                $bucket = in_array($st, ['ordered', 'part_received'], true) ? 'usable' : ($st === 'pending_approval' ? 'pending' : 'draft');
                $lp = $pr['linked_plan_id'] !== null ? (int)$pr['linked_plan_id'] : null;
                $entry = ['po_id' => (int)$pr['po_id'], 'po_no' => (string)$pr['po_no'], 'status' => $st, 'rem' => $q, 'plan_linked' => $lp !== null];
                if ($lp !== null) {
                    $ownPoByP[$lp][$bucket] = round(($ownPoByP[$lp][$bucket] ?? 0.0) + $q, 3);
                    if ($lp === $planId) $ownPo[$bucket][] = $entry;
                } else {
                    $genPo[$bucket][] = $entry;
                }
            }

            $ownReq = ['usable' => [], 'pending' => [], 'draft' => []];
            $genReq = ['usable' => [], 'pending' => [], 'draft' => []];
            $ownReqByP = [];
            foreach ($reqRows as $rr) {
                $q = round((float)$rr['open_qty'], 3);
                if ($q <= 0) continue;
                $st = (string)$rr['status'];
                $bucket = in_array($st, ['approved', 'part_converted'], true) ? 'usable' : ($st === 'pending_approval' ? 'pending' : 'draft');
                $lp = $rr['linked_plan_id'] !== null ? (int)$rr['linked_plan_id'] : null;
                $entry = ['req_id' => (int)$rr['req_id'], 'req_no' => (string)$rr['req_no'], 'status' => $st, 'rem' => $q, 'plan_linked' => $lp !== null];
                if ($lp !== null) {
                    $ownReqByP[$lp][$bucket] = round(($ownReqByP[$lp][$bucket] ?? 0.0) + $q, 3);
                    if ($lp === $planId) $ownReq[$bucket][] = $entry;
                } else {
                    $genReq[$bucket][] = $entry;
                }
            }

            // 3. Allocate generic incoming supply once across plans, oldest in-force plan first (then current draft if not in force).
            $allocFromPool = static function (array &$pool, float &$need): array {
                $takenTotal = 0.0;
                $refs = [];
                foreach ($pool as &$item) {
                    if ($need <= 0) break;
                    if ($item['rem'] <= 0) continue;
                    $t = round(min($need, $item['rem']), 3);
                    if ($t <= 0) continue;
                    $item['rem'] = round($item['rem'] - $t, 3);
                    $need = round($need - $t, 3);
                    $takenTotal = round($takenTotal + $t, 3);
                    $refs[] = $item + ['taken' => $t];
                }
                unset($item);
                return [$takenTotal, $refs];
            };

            $curGenPo = ['usable' => 0.0, 'pending' => 0.0, 'draft' => 0.0];
            $curGenReq = ['usable' => 0.0, 'pending' => 0.0, 'draft' => 0.0];
            $curGenPoRefs = [];
            $curGenReqRefs = [];

            foreach ($allocOrder as $p) {
                $whP = round(array_sum($whAllocByP[$p] ?? []), 3);
                $needUsable = round(max(0.0, ($pendByP[$p] ?? 0.0) - $whP - ($ownPoByP[$p]['usable'] ?? 0.0) - ($ownReqByP[$p]['usable'] ?? 0.0)), 3);
                [$tPoU, $rPoU] = $allocFromPool($genPo['usable'], $needUsable);
                [$tReqU, $rReqU] = $allocFromPool($genReq['usable'], $needUsable);

                $needPending = round(max(0.0, $needUsable - ($ownPoByP[$p]['pending'] ?? 0.0) - ($ownReqByP[$p]['pending'] ?? 0.0)), 3);
                [$tPoP, $rPoP] = $allocFromPool($genPo['pending'], $needPending);
                [$tReqP, $rReqP] = $allocFromPool($genReq['pending'], $needPending);

                $needDraft = round(max(0.0, $needPending - ($ownPoByP[$p]['draft'] ?? 0.0) - ($ownReqByP[$p]['draft'] ?? 0.0)), 3);
                [$tPoD, $rPoD] = $allocFromPool($genPo['draft'], $needDraft);
                [$tReqD, $rReqD] = $allocFromPool($genReq['draft'], $needDraft);

                if ($p === $planId) {
                    $curGenPo = ['usable' => $tPoU, 'pending' => $tPoP, 'draft' => $tPoD];
                    $curGenReq = ['usable' => $tReqU, 'pending' => $tReqP, 'draft' => $tReqD];
                    $curGenPoRefs = array_merge($rPoU, $rPoP, $rPoD);
                    $curGenReqRefs = array_merge($rReqU, $rReqP, $rReqD);
                }
            }

            $onOrder = round(($ownPoByP[$planId]['usable'] ?? 0.0) + $curGenPo['usable'], 3);
            $pendingApprovalPo = round(($ownPoByP[$planId]['pending'] ?? 0.0) + $curGenPo['pending'], 3);
            $draftPo = round(($ownPoByP[$planId]['draft'] ?? 0.0) + $curGenPo['draft'], 3);

            $onReq = round(($ownReqByP[$planId]['usable'] ?? 0.0) + $curGenReq['usable'], 3);
            $subReq = round(($ownReqByP[$planId]['pending'] ?? 0.0) + $curGenReq['pending'], 3);
            $draftReq = round(($ownReqByP[$planId]['draft'] ?? 0.0) + $curGenReq['draft'], 3);

            // Merge PO & requisition references for this plan (group by po_id / req_id).
            $poById = [];
            foreach (array_merge($ownPo['usable'], $ownPo['pending'], $ownPo['draft']) as $e) {
                $pid = $e['po_id'];
                if (!isset($poById[$pid])) {
                    $poById[$pid] = ['po_id' => $pid, 'po_no' => $e['po_no'], 'status' => $e['status'], 'open_qty' => 0.0, 'plan_linked' => true];
                }
                $poById[$pid]['open_qty'] = round($poById[$pid]['open_qty'] + $e['rem'], 3);
            }
            foreach ($curGenPoRefs as $e) {
                $pid = $e['po_id'];
                if (!isset($poById[$pid])) {
                    $poById[$pid] = ['po_id' => $pid, 'po_no' => $e['po_no'], 'status' => $e['status'], 'open_qty' => 0.0, 'plan_linked' => false];
                }
                $poById[$pid]['open_qty'] = round($poById[$pid]['open_qty'] + $e['taken'], 3);
            }
            krsort($poById);
            $trimPos = array_slice(array_values($poById), 0, 10);

            $reqById = [];
            foreach (array_merge($ownReq['usable'], $ownReq['pending'], $ownReq['draft']) as $e) {
                $rid = $e['req_id'];
                if (!isset($reqById[$rid])) {
                    $reqById[$rid] = ['req_id' => $rid, 'req_no' => $e['req_no'], 'status' => $e['status'], 'open_qty' => 0.0, 'plan_linked' => true];
                }
                $reqById[$rid]['open_qty'] = round($reqById[$rid]['open_qty'] + $e['rem'], 3);
            }
            foreach ($curGenReqRefs as $e) {
                $rid = $e['req_id'];
                if (!isset($reqById[$rid])) {
                    $reqById[$rid] = ['req_id' => $rid, 'req_no' => $e['req_no'], 'status' => $e['status'], 'open_qty' => 0.0, 'plan_linked' => false];
                }
                $reqById[$rid]['open_qty'] = round($reqById[$rid]['open_qty'] + $e['taken'], 3);
            }
            krsort($reqById);
            $trimReqs = array_slice(array_values($reqById), 0, 10);

            $reserved = (float)Database::value("SELECT COALESCE(SUM(r.open_qty), 0) FROM wo_reservations r JOIN work_orders w ON w.id = r.wo_id WHERE w.plan_id = ? AND w.status <> 'cancelled' AND r.variant_id = ? AND r.kind = 'trim'", [$planId, $tv]);
            $issued = (float)Database::value("SELECT COALESCE(SUM(wt.issued_qty - wt.returned_qty), 0) FROM wo_trim_lines wt JOIN work_orders w ON w.id = wt.wo_id WHERE w.plan_id = ? AND w.status <> 'cancelled' AND wt.variant_id = ?", [$planId, $tv]);

            $reqT = $roundQty($reqTotal[$tv] ?? 0.0);
            $pendQ = $pendByP[$planId];
            $rawShort = max(0.0, $pendQ - $freeWh - $onOrder - $onReq);
            $rawShortNow = max(0.0, $pendQ - $freeWh);
            $short = $whole ? (float)ceil(round($rawShort, 6)) : round($rawShort, 3);
            $shortNow = $whole ? (float)ceil(round($rawShortNow, 6)) : round($rawShortNow, 3);
            $orderedOrReq = round($onOrder + $pendingApprovalPo + $draftPo + $onReq + $subReq + $draftReq, 3);
            $overTrim = $orderedOrReq > 0 ? round(min($orderedOrReq, max(0.0, $freeWh + $orderedOrReq - $pendQ)), 3) : 0.0;
            $out[] = [
                'variant_id' => $tv,
                'label' => $v['label'],
                'sku' => $v['variant_sku'],
                'uom' => $v['uom'],
                'required_qty' => $reqT,
                'pending_qty' => $pendQ,
                'free_warehouse_qty' => $freeWh,
                'held_qty' => $heldExplicitCur,
                'free_unheld_qty' => $freeUnheld,
                'reserved_qty' => round($reserved, 3),
                'issued_qty' => round($issued, 3),
                'on_order_qty' => $onOrder,
                'pending_approval_po_qty' => $pendingApprovalPo,
                'draft_po_qty' => $draftPo,
                'on_requisition_qty' => $onReq,
                'submitted_req_qty' => $subReq,
                'draft_req_qty' => $draftReq,
                'usable_supply_qty' => round($freeWh + $onOrder + $onReq, 3),
                'awaiting_approval_qty' => round($pendingApprovalPo + $subReq, 3),
                'draft_supply_qty' => round($draftPo + $draftReq, 3),
                'short_qty' => $short,
                'short_now_qty' => $shortNow,
                'over_ordered_qty' => $overTrim > 0.5 ? $overTrim : 0.0,
                'by_warehouse' => $byWh,
                'pos' => $trimPos,
                'requisitions' => $trimReqs,
            ];
        }
        usort($out, fn($a, $b) => [$b['short_qty'] > 0, $b['short_now_qty'] > 0, $a['label']] <=> [$a['short_qty'] > 0, $a['short_now_qty'] > 0, $b['label']]);
        return $out;
    }

    /** GA1-17: Create a trim PO linked to warehouse delivery using standard PO approval rules. */
    public static function purchaseTrims(Request $request, int $planId, int $supplierId, int $locationId, ?string $expectedDate, array $lines): array
    {
        $plan = self::plan($planId, true);
        if ((int)$plan['revision'] === 0 || in_array($plan['status'], ['closed', 'cancelled'], true)) {
            throw AppException::invalidState('Purchase orders are made for an approved plan.');
        }
        $sup = Database::fetch('SELECT id, is_supplier, is_active FROM parties WHERE id = ?', [$supplierId]);
        if (!$sup || !(int)$sup['is_supplier'] || !(int)$sup['is_active']) {
            throw AppException::validation(['supplier_id' => 'Choose an active supplier']);
        }
        $loc = Stock::location($locationId);
        if (!in_array($loc['type'], ['warehouse', 'shop'], true)) {
            throw AppException::validation(['location_id' => 'Deliver trims to a warehouse or shop']);
        }
        Scope::assert($request, $locationId, 'the delivery location');
        $poLines = [];
        foreach ($lines as $i => $l) {
            $vid = (int)$l['variant_id'];
            $v = Stock::variant($vid);
            if ($v['item_type'] !== 'accessory') {
                throw AppException::validation(["lines.$i.variant_id" => $v['label'] . ' is not a trim / accessory item']);
            }
            $qty = (float)$l['qty'];
            Stock::assertWholeUnits($v, $qty);
            [$rate, $tax] = self::resolvePurchaseRate($supplierId, $vid, $l['rate'] !== null ? (float)$l['rate'] : null);
            $poLines[] = ['variant_id' => $vid, 'qty' => $qty, 'rate' => $rate, 'tax_rate' => $tax, 'plan_id' => $planId];
        }
        $po = self::createDraftPo(
            $request,
            $plan,
            $supplierId,
            $locationId,
            $expectedDate,
            $poLines,
            'Trims for school job card ' . $plan['plan_no']
        );
        Audit::log($request, 'production_plan_trim_po', 'school_production_plans', $planId, null, ['po_id' => $po['id'], 'po_no' => $po['po_no'], 'lines' => count($poLines)]);
        return $po;
    }

    /**
     * PB-3: Create purchase order(s) for chosen fabric and/or trim lines from an approved School Job Card.
     * Groups into one PO per (supplier, delivery place). Fabric lines carry plan_fabric_id; trim lines are plain.
     * Ordering fabric metres above Short warns without blocking.
     * @return array{pos: array<int, array{id:int, po_no:string, status:string, message:string}>, po: ?array, warnings: string[]}
     */
    public static function purchaseItems(Request $request, int $planId, ?int $supplierId, ?int $locationId, ?string $expectedDate, array $lines): array
    {
        $plan = self::plan($planId, true);
        if ((int)$plan['revision'] === 0) {
            throw AppException::businessRule('Approve the card first.');
        }
        if (in_array($plan['status'], ['closed', 'cancelled'], true)) {
            throw AppException::businessRule('This card is ' . $plan['status'] . '.');
        }
        self::refreshHolds($planId);
        $fabricByVar = [];
        foreach (self::fabricStatus($planId) as $f) {
            $fabricByVar[$f['fabric_variant_id']] = $f;
        }
        $validatedSup = [];
        $validatedLoc = [];
        $groups = [];
        $warnings = [];
        $fabricOrderedByVar = [];
        foreach ($lines as $i => $l) {
            $sid = (int)($l['supplier_id'] ?? $supplierId ?? 0);
            $locId = (int)($l['location_id'] ?? $locationId ?? 0);
            $eta = $l['expected_date'] ?? $expectedDate;
            if ($sid <= 0) {
                throw AppException::validation(["lines.$i.supplier_id" => 'Choose a supplier']);
            }
            if ($locId <= 0) {
                throw AppException::validation(["lines.$i.location_id" => 'Choose a delivery location']);
            }
            if (!isset($validatedSup[$sid])) {
                $sup = Database::fetch('SELECT id, is_supplier, is_active FROM parties WHERE id = ?', [$sid]);
                if (!$sup || !(int)$sup['is_supplier'] || !(int)$sup['is_active']) {
                    throw AppException::validation(['supplier_id' => 'Choose an active supplier']);
                }
                $validatedSup[$sid] = true;
            }
            if (!isset($validatedLoc[$locId])) {
                $loc = Stock::location($locId);
                if (!in_array($loc['type'], ['warehouse', 'shop'], true) || !(int)$loc['is_active']) {
                    throw AppException::validation(['location_id' => 'Deliver to an active warehouse or shop']);
                }
                Scope::assert($request, $locId, 'the delivery location');
                $validatedLoc[$locId] = true;
            }
            $vid = (int)$l['variant_id'];
            $v = Stock::variant($vid);
            if (!(int)$v['variant_active'] || !(int)$v['is_active']) {
                throw AppException::validation(["lines.$i.variant_id" => $v['label'] . ' is no longer active']);
            }
            $qty = (float)$l['qty'];
            Stock::assertWholeUnits($v, $qty);
            $poLine = ['variant_id' => $vid, 'qty' => $qty];
            $kind = null;
            if ($v['item_type'] === 'fabric') {
                if (!isset($fabricByVar[$vid])) {
                    throw AppException::validation(["lines.$i.variant_id" => $v['label'] . ' is not a fabric on this school job card']);
                }
                $poLine['plan_fabric_id'] = $fabricByVar[$vid]['id'];
                $fabricOrderedByVar[$vid] = round(($fabricOrderedByVar[$vid] ?? 0.0) + $qty, 3);
                $kind = 'fabric';
            } elseif ($v['item_type'] === 'accessory') {
                $poLine['plan_id'] = $planId;
                $kind = 'trim';
            } elseif (in_array($vid, $boughtIds ??= array_column(self::boughtItems($plan), 'variant_id'), true)) {
                $poLine['plan_id'] = $planId;
                $kind = 'trim';
            } else {
                throw AppException::validation(["lines.$i.variant_id" => $v['label'] . ' is not bought for this school job card']);
            }
            [$rate, $tax] = self::resolvePurchaseRate($sid, $vid, $l['rate'] !== null ? (float)$l['rate'] : null);
            $poLine['rate'] = $rate;
            $poLine['tax_rate'] = $tax;
            $key = $sid . '|' . $locId;
            if (!isset($groups[$key])) {
                $groups[$key] = ['supplier_id' => $sid, 'location_id' => $locId, 'expected_dates' => [], 'lines' => [], 'kinds' => []];
            }
            if ($eta) $groups[$key]['expected_dates'][] = $eta;
            $groups[$key]['kinds'][$kind] = true;
            $groups[$key]['lines'][] = $poLine;
        }
        foreach ($fabricOrderedByVar as $vid => $orderedM) {
            $shortM = (float)$fabricByVar[$vid]['to_purchase_m'];
            if ($orderedM > $shortM + 0.0005) {
                $warnings[] = sprintf('%s: ordered %s m, which is above the %s m still short.', $fabricByVar[$vid]['label'], Stock::fmt($orderedM), Stock::fmt($shortM));
            }
        }
        $pos = [];
        foreach ($groups as $g) {
            $hasFab = !empty($g['kinds']['fabric']);
            $hasTrim = !empty($g['kinds']['trim']);
            $prefix = ($hasFab && $hasTrim) ? 'Fabric and trims' : ($hasFab ? 'Fabric' : 'Trims');
            $eta = $g['expected_dates'] ? min($g['expected_dates']) : null;
            $pos[] = self::createDraftPo(
                $request,
                $plan,
                $g['supplier_id'],
                $g['location_id'],
                $eta,
                $g['lines'],
                $prefix . ' for school job card ' . $plan['plan_no']
            );
        }
        Audit::log($request, 'production_plan_purchase_items', 'school_production_plans', $planId, null, [
            'pos' => array_column($pos, 'po_no'),
            'lines' => count($lines),
        ]);
        return ['pos' => $pos, 'po' => $pos[0] ?? null, 'warnings' => $warnings];
    }

    /** GA1-18: Planned standard cost, PO committed/received spend, actual work-card cost, and agreement margin. */
    public static function costSummary(int $planId, ?array $user = null): array
    {
        $plan = self::plan($planId);
        $schoolId = (int)$plan['school_id'];
        $inForce = (int)$plan['revision'] > 0;
        $lines = self::lines($planId);

        $byGarment = [];
        $plannedToMakeCost = 0.0;
        $plannedQuotaCost = 0.0;
        $pricedToMakePcs = 0.0;
        $unpricedToMakePcs = 0.0;
        $totalQuotaPcs = 0.0;

        $agreementFlat = [];
        $agreementBySize = [];
        if ($plan['agreement_id']) {
            foreach (Database::fetchAll(
                'SELECT l.item_id, l.size, l.rate, pr.tax_included
                   FROM school_agreement_lines l
                   LEFT JOIN price_rules pr ON pr.id = l.price_rule_id
                  WHERE l.agreement_id = ?',
                [(int)$plan['agreement_id']]
            ) as $ar) {
                $iid = (int)$ar['item_id'];
                $sz = (string)($ar['size'] ?? '');
                $entry = [
                    'rate' => (float)$ar['rate'],
                    'tax_included' => $ar['tax_included'] !== null ? (bool)$ar['tax_included'] : true,
                ];
                if ($sz === '') $agreementFlat[$iid] = $entry;
                else $agreementBySize[$iid][$sz] = $entry;
            }
        }
        $itemTaxRates = [];
        $lineItemIds = array_values(array_unique(array_map(fn($l) => (int)$l['item_id'], $lines)));
        if ($lineItemIds) {
            foreach (Database::fetchAll('SELECT id, tax_rate FROM items WHERE id IN (' . Database::placeholders($lineItemIds) . ')', $lineItemIds) as $ir) {
                $itemTaxRates[(int)$ir['id']] = (float)($ir['tax_rate'] ?? 0);
            }
        }
        $agreementRevenue = 0.0;
        $agreementGrossRevenue = 0.0;
        $agreementCoveredPcs = 0.0;
        $garmentAgrPcs = [];
        $garmentAgrGross = [];

        foreach ($lines as $l) {
            $pid = (int)$l['pattern_id'];
            $itemId = (int)$l['item_id'];
            $vid = (int)$l['variant_id'];
            $size = $l['size'] !== null && $l['size'] !== '' ? (string)$l['size'] : null;
            if (!isset($byGarment[$pid])) {
                $byGarment[$pid] = [
                    'pattern_id' => $pid, 'pattern_code' => $l['pattern_code'], 'pattern_name' => $l['pattern_name'], 'item_id' => $itemId,
                    'quota_pcs' => 0.0, 'to_make_pcs' => 0.0, 'good_pcs' => 0.0,
                    'planned_cost' => 0.0, 'planned_quota_cost' => 0.0, 'unpriced_pcs' => 0.0,
                    'actual_fabric_cost' => 0.0, 'actual_trim_cost' => 0.0, 'actual_consumed_trim_cost' => 0.0,
                    'actual_job_cost' => 0.0, 'actual_wage_cost' => 0.0, 'actual_overhead_cost' => 0.0, 'actual_other_cost' => 0.0,
                    'committed_cost' => 0.0, 'actual_cost' => 0.0, 'material_wip_cost' => 0.0,
                    'standard_total' => 0.0, 'variance_amount' => 0.0, 'actual_variance_amount' => 0.0,
                    'agreement_rate' => isset($agreementFlat[$itemId]) ? $agreementFlat[$itemId]['rate'] : null,
                    'agreement_revenue' => null, 'agreement_gross_revenue' => null, 'projected_margin' => null,
                ];
            }
            $sheet = Costing::activeSheet($itemId, $schoolId, $size, $pid);
            $unitStd = $sheet ? (float)$sheet['total_cost'] : null;
            if ($unitStd === null) {
                $sc = Database::value('SELECT standard_cost FROM item_variants WHERE id = ?', [$vid]);
                if ($sc !== null && $sc !== false) $unitStd = (float)$sc;
            }
            $quota = self::workingQty($l, $inForce);
            $toMake = (float)$l['to_make'];
            $totalQuotaPcs += $quota;
            $byGarment[$pid]['quota_pcs'] = round($byGarment[$pid]['quota_pcs'] + $quota, 3);
            $byGarment[$pid]['to_make_pcs'] = round($byGarment[$pid]['to_make_pcs'] + $toMake, 3);
            if ($unitStd !== null) {
                $lineToMake = round($toMake * $unitStd, 2);
                $lineQuota = round($quota * $unitStd, 2);
                $plannedToMakeCost += $lineToMake;
                $plannedQuotaCost += $lineQuota;
                $pricedToMakePcs += $toMake;
                $byGarment[$pid]['planned_cost'] = round($byGarment[$pid]['planned_cost'] + $lineToMake, 2);
                $byGarment[$pid]['planned_quota_cost'] = round($byGarment[$pid]['planned_quota_cost'] + $lineQuota, 2);
            } else {
                $unpricedToMakePcs += $toMake;
                $byGarment[$pid]['unpriced_pcs'] = round($byGarment[$pid]['unpriced_pcs'] + $toMake, 3);
            }
            // AN-26: Resolve agreement rates by size first (then flat fallback) and compare ex-GST net revenue to cost.
            $agr = ($size !== null && isset($agreementBySize[$itemId][$size]))
                ? $agreementBySize[$itemId][$size]
                : ($agreementFlat[$itemId] ?? null);
            if ($agr !== null) {
                $taxRate = $itemTaxRates[$itemId] ?? 0.0;
                $grossRev = round($quota * $agr['rate'], 2);
                $netRev = Pricing::line($quota, $agr['rate'], 0.0, $taxRate, $agr['tax_included'])['taxable'];
                $agreementRevenue = round($agreementRevenue + $netRev, 2);
                $agreementGrossRevenue = round($agreementGrossRevenue + $grossRev, 2);
                $agreementCoveredPcs += $quota;
                $garmentAgrPcs[$pid] = ($garmentAgrPcs[$pid] ?? 0.0) + $quota;
                $garmentAgrGross[$pid] = ($garmentAgrGross[$pid] ?? 0.0) + $grossRev;
                $byGarment[$pid]['agreement_revenue'] = round(($byGarment[$pid]['agreement_revenue'] ?? 0.0) + $netRev, 2);
                $byGarment[$pid]['agreement_gross_revenue'] = round(($byGarment[$pid]['agreement_gross_revenue'] ?? 0.0) + $grossRev, 2);
            }
        }

        // Fabric PO committed and immutable received spend (scoped by PO/GRN location when user is provided).
        $poParams = [$planId];
        $poScope = $user !== null ? Scope::sql($user, 'po.location_id', $poParams) : '';
        $poCommitted = (float)Database::value(
            "SELECT COALESCE(SUM(pl.qty * pl.rate * (1 - COALESCE(pl.discount_pct, 0) / 100)), 0)
               FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id JOIN plan_fabrics pf ON pf.id = pl.plan_fabric_id
              WHERE pf.plan_id = ? AND po.status <> 'cancelled'$poScope",
            $poParams
        );
        $grnParams = [$planId];
        $grnScope = $user !== null ? Scope::sql($user, 'g.location_id', $grnParams) : '';
        $poReceived = (float)Database::value(
            "SELECT COALESCE(SUM(gl.qty_accepted * gl.rate * (1 - COALESCE(gl.discount_pct, 0) / 100)), 0)
               FROM goods_receipt_lines gl JOIN goods_receipts g ON g.id = gl.grn_id
               JOIN purchase_order_lines pl ON pl.id = gl.po_line_id JOIN plan_fabrics pf ON pf.id = pl.plan_fabric_id
              WHERE pf.plan_id = ? AND g.status <> 'cancelled' AND gl.qty_accepted > 0$grnScope",
            $grnParams
        );

        // Actual costs across linked non-cancelled work orders (scoped by unit/receipt/source locations).
        $wos = Database::fetchAll("SELECT id, pattern_id, output_item_id, unit_location_id, receipt_location_id, fabric_source_location_id FROM work_orders WHERE plan_id = ? AND status <> 'cancelled' ORDER BY id", [$planId]);
        $scopedOutWos = 0;
        $act = ['fabric' => 0.0, 'trim' => 0.0, 'consumed_trim' => 0.0, 'job' => 0.0, 'wage' => 0.0, 'overhead' => 0.0, 'other' => 0.0, 'committed' => 0.0, 'actual' => 0.0, 'wip' => 0.0, 'good_pcs' => 0.0, 'standard_total' => 0.0, 'variance' => 0.0, 'actual_variance' => 0.0, 'has_variance' => false];
        foreach ($wos as $wo) {
            if ($user !== null && !Scope::allows($user, (int)$wo['unit_location_id']) && !Scope::allows($user, (int)$wo['receipt_location_id']) && !Scope::allows($user, (int)$wo['fabric_source_location_id'])) {
                $scopedOutWos++;
                continue;
            }
            $wc = Costing::workOrderCost((int)$wo['id']);
            $act['fabric'] += (float)$wc['fabric_cost'];
            $act['trim'] += (float)$wc['trim_cost'];
            $act['consumed_trim'] += (float)$wc['consumed_trim_cost'];
            $act['job'] += (float)$wc['job_cost'];
            $act['wage'] += (float)$wc['wage_cost'];
            $act['overhead'] += (float)$wc['overhead_cost'];
            $act['other'] += (float)$wc['other_cost'];
            $act['committed'] += (float)$wc['total_cost'];
            $act['actual'] += (float)$wc['actual_total_cost'];
            $act['wip'] += (float)$wc['material_wip_cost'];
            $act['good_pcs'] += (float)$wc['good_pcs'];
            if ($wc['standard_total'] !== null) $act['standard_total'] += (float)$wc['standard_total'];
            if ($wc['variance_amount'] !== null) { $act['variance'] += (float)$wc['variance_amount']; $act['has_variance'] = true; }
            if ($wc['actual_variance_amount'] !== null) $act['actual_variance'] += (float)$wc['actual_variance_amount'];

            $pid = $wo['pattern_id'] !== null ? (int)$wo['pattern_id'] : null;
            if ($pid && isset($byGarment[$pid])) {
                $g = &$byGarment[$pid];
                $g['good_pcs'] = round($g['good_pcs'] + (float)$wc['good_pcs'], 3);
                $g['actual_fabric_cost'] = round($g['actual_fabric_cost'] + (float)$wc['fabric_cost'], 2);
                $g['actual_trim_cost'] = round($g['actual_trim_cost'] + (float)$wc['trim_cost'], 2);
                $g['actual_consumed_trim_cost'] = round($g['actual_consumed_trim_cost'] + (float)$wc['consumed_trim_cost'], 2);
                $g['actual_job_cost'] = round($g['actual_job_cost'] + (float)$wc['job_cost'], 2);
                $g['actual_wage_cost'] = round($g['actual_wage_cost'] + (float)$wc['wage_cost'], 2);
                $g['actual_overhead_cost'] = round($g['actual_overhead_cost'] + (float)$wc['overhead_cost'], 2);
                $g['actual_other_cost'] = round($g['actual_other_cost'] + (float)$wc['other_cost'], 2);
                $g['committed_cost'] = round($g['committed_cost'] + (float)$wc['total_cost'], 2);
                $g['actual_cost'] = round($g['actual_cost'] + (float)$wc['actual_total_cost'], 2);
                $g['material_wip_cost'] = round($g['material_wip_cost'] + (float)$wc['material_wip_cost'], 2);
                if ($wc['standard_total'] !== null) $g['standard_total'] = round($g['standard_total'] + (float)$wc['standard_total'], 2);
                if ($wc['variance_amount'] !== null) $g['variance_amount'] = round($g['variance_amount'] + (float)$wc['variance_amount'], 2);
                if ($wc['actual_variance_amount'] !== null) $g['actual_variance_amount'] = round($g['actual_variance_amount'] + (float)$wc['actual_variance_amount'], 2);
                unset($g);
            }
        }
        foreach ($byGarment as $pid => &$g) {
            if (($garmentAgrPcs[$pid] ?? 0.0) > 0 && $g['agreement_rate'] === null) {
                $g['agreement_rate'] = round($garmentAgrGross[$pid] / $garmentAgrPcs[$pid], 2);
            }
            if ($g['agreement_revenue'] !== null) {
                $g['projected_margin'] = round($g['agreement_revenue'] - $g['planned_quota_cost'], 2);
            }
        }
        unset($g);

        $hasAgreement = $plan['agreement_id'] !== null && $agreementCoveredPcs > 0;
        $projMargin = $hasAgreement ? round($agreementRevenue - $plannedQuotaCost, 2) : null;
        $projMarginPct = $hasAgreement && $agreementRevenue > 0 ? round($projMargin / $agreementRevenue * 100, 2) : null;
        return [
            'scoped' => $user !== null && Scope::locations($user) !== null,
            'scoped_out_work_orders' => $scopedOutWos,
            'planned' => [
                'to_make_cost' => round($plannedToMakeCost, 2),
                'quota_cost' => round($plannedQuotaCost, 2),
                'priced_to_make_pcs' => round($pricedToMakePcs, 3),
                'unpriced_to_make_pcs' => round($unpricedToMakePcs, 3),
                'total_quota_pcs' => round($totalQuotaPcs, 3),
            ],
            'po_spend' => [
                'committed' => round($poCommitted, 2),
                'received' => round($poReceived, 2),
            ],
            'actual' => [
                'fabric_cost' => round($act['fabric'], 2),
                'trim_cost' => round($act['trim'], 2),
                'consumed_trim_cost' => round($act['consumed_trim'], 2),
                'job_cost' => round($act['job'], 2),
                'wage_cost' => round($act['wage'], 2),
                'overhead_cost' => round($act['overhead'], 2),
                'other_cost' => round($act['other'], 2),
                'committed_total_cost' => round($act['committed'], 2),
                'actual_total_cost' => round($act['actual'], 2),
                'material_wip_cost' => round($act['wip'], 2),
                'good_pcs' => round($act['good_pcs'], 3),
                'cost_per_good_piece' => $act['good_pcs'] > 0 ? round($act['actual'] / $act['good_pcs'], 2) : null,
                'standard_total' => $act['standard_total'] > 0 ? round($act['standard_total'], 2) : null,
                'variance_amount' => $act['has_variance'] ? round($act['variance'], 2) : null,
                'actual_variance_amount' => $act['has_variance'] ? round($act['actual_variance'], 2) : null,
            ],
            'agreement' => [
                'agreement_id' => $plan['agreement_id'] !== null ? (int)$plan['agreement_id'] : null,
                'estimated_revenue' => $hasAgreement ? round($agreementRevenue, 2) : null,
                'estimated_gross_revenue' => $hasAgreement ? round($agreementGrossRevenue, 2) : null,
                'revenue_basis' => 'ex_gst',
                'covered_quota_pcs' => round($agreementCoveredPcs, 3),
                'projected_margin' => $projMargin,
                'projected_margin_pct' => $projMarginPct,
            ],
            'by_garment' => array_values($byGarment),
        ];
    }

    /**
     * Default unit for each pattern in the plan: the unit of the last non-cancelled work card of that garment,
     * else the unit most used by the plan's other garments, else null.
     * @return array<int, ?int> pattern_id => unit_location_id
     */
    public static function defaultUnits(int $planId): array
    {
        $patterns = Database::fetchAll(
            'SELECT DISTINCT l.pattern_id, l.item_id FROM plan_lines l WHERE l.plan_id = ? ORDER BY l.pattern_id',
            [$planId]
        );
        if (!$patterns) return [];
        $own = [];
        foreach ($patterns as $p) {
            $pid = (int)$p['pattern_id'];
            $itemId = (int)$p['item_id'];
            $uid = Database::value(
                "SELECT w.unit_location_id FROM work_orders w JOIN locations u ON u.id = w.unit_location_id
                  WHERE w.status <> 'cancelled' AND u.type = 'unit' AND u.is_active = 1
                    AND (w.pattern_id = ? OR w.output_item_id = ?)
                  ORDER BY (w.pattern_id = ?) DESC, w.id DESC LIMIT 1",
                [$pid, $itemId, $pid]
            );
            $own[$pid] = $uid !== null ? (int)$uid : null;
        }
        $planMostUsed = Database::value(
            "SELECT w.unit_location_id FROM work_orders w JOIN locations u ON u.id = w.unit_location_id
              WHERE w.plan_id = ? AND w.status <> 'cancelled' AND u.type = 'unit' AND u.is_active = 1
              GROUP BY w.unit_location_id ORDER BY COUNT(*) DESC, MAX(w.id) DESC LIMIT 1",
            [$planId]
        );
        $fallback = $planMostUsed !== null ? (int)$planMostUsed : null;
        if ($fallback === null) {
            $counts = [];
            foreach ($own as $u) {
                if ($u !== null) $counts[$u] = ($counts[$u] ?? 0) + 1;
            }
            if ($counts) {
                arsort($counts);
                $fallback = (int)array_key_first($counts);
            }
        }
        foreach ($own as $pid => $u) {
            if ($u === null) $own[$pid] = $fallback;
        }
        return $own;
    }

    /**
     * Release job cards (the plan locked by the caller): one card per garment (pattern and fabric) with all its sizes
     * inside, linked to the plan lines, in the plan's production batch. If a size appears in more than one class group
     * of the same garment, the collision goes into a second card so each card line stays one-to-one with its plan line.
     * The card's fabric and trims are reserved at the source — never more than is free there, and the fabric never more
     * than is free for this plan. Pieces never pass what is to make.
     * $h: unit_location_id?, unit_by_pattern?, source_location_id, receipt_location_id, start_date, due_date?, expected_return_date?, priority?, instructions?, job_rate?
     * @param array<int, float> $qtyByLine plan line id => pieces
     * @return int[] the job cards made
     */
    public static function release(Request $request, array $plan, array $h, array $qtyByLine): array
    {
        $planId = (int)$plan['id'];
        $completed = self::completedByLine($planId);
        $lines = [];
        foreach (self::lines($planId, true) as $l) $lines[(int)$l['id']] = $l;
        foreach ($qtyByLine as $lid => $q) {
            if ($q <= 0) continue;
            $l = $lines[$lid] ?? null;
            if (!$l) throw AppException::validation(['lines' => 'A line is not part of this plan']);
            if (abs($q - round($q)) > 0.0001) throw AppException::validation(['lines' => 'Release whole garments']);
            $left = self::pendingQty($l, $completed[(int)$l['id']] ?? 0);
            if ($q > $left + 0.0005) {
                throw AppException::businessRule(sprintf('Size %s of %s (%s): only %s pieces are left to release, not %s.', $l['size'], $l['pattern_name'], $l['group_label'], Stock::fmt(max(0, $left)), Stock::fmt($q)));
            }
        }
        $lineFabrics = self::lineFabrics($planId, array_values($lines));
        $cardsByPatternFabric = [];
        foreach ($lines as $lid => $l) {
            $q = (float)($qtyByLine[$lid] ?? 0);
            if ($q <= 0) continue;
            $compIds = array_map(fn($c) => (int)$c['fabric_variant_id'], $lineFabrics[$lid] ?? []);
            $fabSig = $compIds ? implode(',', $compIds) : (string)(int)$l['fabric_variant_id'];
            $key = (int)$l['pattern_id'] . '|' . $fabSig;
            $vid = (int)$l['variant_id'];
            $placed = false;
            foreach ($cardsByPatternFabric[$key] ?? [] as $idx => $bucket) {
                if (!isset($bucket['variants'][$vid])) {
                    $cardsByPatternFabric[$key][$idx]['parts'][] = ['line' => $l, 'qty' => $q];
                    $cardsByPatternFabric[$key][$idx]['variants'][$vid] = true;
                    $placed = true;
                    break;
                }
            }
            if (!$placed) {
                $cardsByPatternFabric[$key][] = [
                    'parts' => [['line' => $l, 'qty' => $q]],
                    'variants' => [$vid => true],
                ];
            }
        }
        $cards = [];
        foreach ($cardsByPatternFabric as $buckets) {
            foreach ($buckets as $b) $cards[] = $b['parts'];
        }
        if (!$cards) throw AppException::validation(['lines' => 'Enter the pieces to release for at least one size']);
        $batchId = $plan['batch_id'] !== null ? (int)$plan['batch_id'] : null;
        if (!$batchId) {
            $batchId = Database::insert('production_batches', [
                'batch_no' => Sequence::next('production_batch'), 'school_id' => (int)$plan['school_id'], 'season' => $plan['season'],
                'title' => $plan['title'] ?: ('Plan ' . $plan['plan_no']), 'agreement_id' => $plan['agreement_id'], 'plan_id' => $planId, 'created_by' => (int)$request->user['user_id'],
            ]);
            Database::execute('UPDATE school_production_plans SET batch_id = ? WHERE id = ?', [$batchId, $planId]);
        }
        $source = (int)$h['source_location_id'];
        $unitByPattern = is_array($h['unit_by_pattern'] ?? null) ? $h['unit_by_pattern'] : [];
        $rateByPattern = is_array($h['job_rate_by_pattern'] ?? null) ? $h['job_rate_by_pattern'] : [];
        $fabricPending = self::pendingFabric(array_values($lines), $completed, $planId);
        $made = [];
        foreach ($cards as $parts) {
            $first = $parts[0]['line'];
            $patternId = (int)$first['pattern_id'];
            $unitId = (int)($unitByPattern[$patternId] ?? $h['unit_location_id'] ?? 0);
            if ($unitId <= 0) throw AppException::validation(['unit_location_id' => 'Choose a unit for ' . $first['pattern_name']]);
            $isOutside = (bool)Database::value('SELECT party_id FROM locations WHERE id = ?', [$unitId]);
            $cardJobRate = $isOutside
                ? (array_key_exists($patternId, $rateByPattern) ? $rateByPattern[$patternId] : ($h['job_rate'] ?? null))
                : null;
            $batchPieces = (int)array_sum(array_column($parts, 'qty'));
            $fid = (int)$first['fabric_variant_id'];
            $releasedByFab = [];
            foreach ($parts as $p) {
                $plid = (int)$p['line']['id'];
                $bom = $p['line']['bom_id'] ? Database::fetch('SELECT * FROM boms WHERE id = ?', [(int)$p['line']['bom_id']]) : null;
                if (!$bom) throw AppException::businessRule($first['pattern_name'] . ' has no approved cutting standard. Recheck its stock and fabric first.');
                $comps = $lineFabrics[$plid] ?? [['fabric_variant_id' => (int)$p['line']['fabric_variant_id'], 'metres_per_pc' => (float)$p['line']['metres_per_pc']]];
                foreach ($comps as $comp) {
                    $cfid = (int)$comp['fabric_variant_id'];
                    $releasedByFab[$cfid] = ($releasedByFab[$cfid] ?? 0.0) + $p['qty'] * (float)$comp['metres_per_pc'];
                }
            }
            $plannedByFab = [];
            foreach ($releasedByFab as $cfid => $relM) {
                $before = $fabricPending[$cfid] ?? $relM;
                $fabricPending[$cfid] = max(0.0, $before - $relM);
                $plannedByFab[$cfid] = self::releaseMetres($before, $fabricPending[$cfid]);
            }
            $plannedMetres = $plannedByFab[$fid] ?? 0.0;
            $groupLabels = [];
            foreach ($parts as $p) {
                $gl = trim((string)($p['line']['group_label'] ?? ''));
                if ($gl !== '' && !in_array($gl, $groupLabels, true)) $groupLabels[] = $gl;
            }
            $groupsText = implode(', ', $groupLabels);
            $cardTitle = $first['pattern_name'] . ($groupsText !== '' ? ' · ' . $groupsText : '');
            $in = new Input([
                'unit_location_id' => $unitId, 'output_item_id' => (int)$first['item_id'], 'fabric_source_location_id' => $source,
                'receipt_location_id' => $h['receipt_location_id'], 'start_date' => $h['start_date'], 'due_date' => $h['due_date'] ?? null,
                'expected_return_date' => $h['expected_return_date'] ?? null, 'priority' => $h['priority'] ?? 'normal', 'job_rate' => $cardJobRate,
                'instructions' => trim(($h['instructions'] ?? '') . "\n" . $plan['plan_no'] . ' · ' . $cardTitle),
                'school_id' => (int)$plan['school_id'], 'pattern_name' => $first['pattern_name'],
                'fabric_variant_id' => (int)$first['fabric_variant_id'], 'metres_per_pc' => $batchPieces > 0 ? round($plannedMetres / $batchPieces, 3) : null,
                'lines' => array_map(fn($p) => ['variant_id' => (int)$p['line']['variant_id'], 'planned_qty' => $p['qty']], $parts),
            ]);
            $card = WorkOrderController::readCard($in);
            $in->done();
            $card['pattern_id'] = $patternId;
            $cardPlan = WorkOrderController::planCard($request, $card);
            $cardPlan['metres'] = round($plannedMetres, 3);
            $metresByVariant = [];
            foreach ($parts as $p) {
                $vid = (int)$p['line']['variant_id'];
                $metresByVariant[$vid] = ($metresByVariant[$vid] ?? 0.0) + $p['qty'] * (float)$p['line']['metres_per_pc'];
            }
            foreach ($cardPlan['lines'] as &$line) $line['planned_metres'] = $metresByVariant[$line['variant_id']];
            unset($line);
            $cardPlan['bom_id'] = (int)$first['bom_id'];
            $cardPlan['bom_version'] = (int)Database::value('SELECT version_no FROM boms WHERE id = ?', [(int)$first['bom_id']]);
            if (!$cardPlan['fabric_id']) throw AppException::businessRule($first['pattern_name'] . ' has no fabric in its cutting standard.');
            $woId = WorkOrderController::createCard($request, $cardPlan, $batchId);
            Database::execute('UPDATE work_orders SET plan_id = ?, pattern_id = ? WHERE id = ?', [$planId, $patternId, $woId]);
            foreach ($parts as $p) {
                Database::execute('UPDATE work_order_lines SET plan_line_id = ? WHERE wo_id = ? AND variant_id = ?', [(int)$p['line']['id'], $woId, (int)$p['line']['variant_id']]);
                Database::execute('UPDATE plan_lines SET released_qty = released_qty + ? WHERE id = ?', [$p['qty'], (int)$p['line']['id']]);
            }
            // Fabric (every component of a multi-fabric cut kit): never more than is free for this plan at the source.
            ksort($plannedByFab);
            foreach ($plannedByFab as $cfid => $metres) {
                $metres = round((float)$metres, 3);
                if ($metres <= 0) continue;
                WoReservations::lockStock($cfid, $source);
                $free = self::freeForPlan($planId, $cfid, $source);
                if ($metres > $free + 0.0005) {
                    $who = Database::fetchAll('SELECT p.plan_no, s.name, h.metres FROM plan_fabric_holds h JOIN school_production_plans p ON p.id = h.plan_id JOIN schools s ON s.id = p.school_id WHERE h.fabric_variant_id = ? AND h.location_id = ? AND h.plan_id <> ? AND h.metres > 0 AND ' . self::IN_FORCE, [$cfid, $source, $planId]);
                    throw AppException::businessRule(sprintf('%s needs %s m of %s, but only %s m is free for this plan at %s.%s Release fewer pieces, or wait for the fabric.',
                        $cardTitle, Stock::fmt($metres), Stock::variant($cfid)['label'], Stock::fmt($free), Stock::location($source)['name'],
                        $who ? ' It is held for ' . implode(', ', array_map(fn($h) => $h['name'] . ' (' . $h['plan_no'] . ', ' . Stock::fmt((float)$h['metres']) . ' m)', $who)) . ': to give it to this school, revise that card first.' : ''));
                }
                WoReservations::reserve($woId, $cfid, $source, 'fabric', $metres, $planId);
                self::addHold($planId, $cfid, $source, -min($metres, self::ownHold($planId, $cfid, $source)));
            }
            // Trims, as the card needs them: never more than is free for this plan at the source.
            foreach (Database::fetchAll('SELECT variant_id, required_qty FROM wo_trim_lines WHERE wo_id = ?', [$woId]) as $t) {
                $q = (float)$t['required_qty'];
                if ($q <= 0) continue;
                $tv = (int)$t['variant_id'];
                WoReservations::lockStock($tv, $source);
                $free = self::freeTrimForPlan($planId, $tv, $source);
                if ($q > $free + 0.0005) {
                    throw AppException::businessRule(sprintf('%s needs %s of %s, but only %s is free for this plan at %s. Release fewer pieces, or get the trims in first.',
                        $cardTitle, Stock::fmt($q), Stock::variant($tv)['label'], Stock::fmt(max(0, $free)), Stock::location($source)['name']));
                }
                WoReservations::reserve($woId, $tv, $source, 'trim', $q, $planId);
                self::addTrimHold($planId, $tv, $source, -min($q, self::ownTrimHold($planId, $tv, $source)));
            }
            $made[] = $woId;
        }
        self::recordStockCount($planId);
        Audit::log($request, 'production_plan_released', 'school_production_plans', $planId, null, [
            'work_orders' => array_map(fn($id) => Database::value('SELECT wo_no FROM work_orders WHERE id = ?', [$id]), $made),
            'pieces' => array_sum($qtyByLine),
        ]);
        return $made;
    }

    // ── Hooks from other modules ───────────────────────────────────────────

    /**
     * A plan's job card was cancelled or closed (WorkOrderController): what was still reserved goes back — its fabric
     * back to the plan's hold — and the pieces not made go back to the plan to release again.
     * @param array $givenBack WoReservations::releaseAll()
     */
    public static function onWoEnded(array $wo, string $how, array $givenBack): void
    {
        if (empty($wo['plan_id'])) return;
        $planId = (int)$wo['plan_id'];
        $plan = Database::fetch('SELECT * FROM school_production_plans WHERE id = ? FOR UPDATE', [$planId]);
        if (!$plan) return;
        self::recountReleased($planId, $how === 'cancelled' ? (int)$wo['id'] : null);
        if (in_array($plan['status'], ['closed', 'cancelled'], true)) return;
        foreach ($givenBack as $g) {
            if ($g['kind'] === 'fabric') self::addHold($planId, $g['variant_id'], $g['location_id'], $g['qty']);
            elseif ($g['kind'] === 'trim') self::addTrimHold($planId, $g['variant_id'], $g['location_id'], $g['qty']);
        }
        self::refreshHolds($planId);
        self::refreshTrimHolds($planId);
    }

    /**
     * Pieces of each line that its work cards still answer for: all that is planned on an open card; on a closed one the good
     * pieces and those still being repaired or waiting for a decision. The rest can be released again.
     */
    public static function recountReleased(int $planId, ?int $cancelledWo = null): void
    {
        Database::execute("UPDATE plan_lines l LEFT JOIN (
                SELECT wl.plan_line_id AS lid, SUM(CASE WHEN w.status = 'cancelled' OR w.id <=> ? THEN 0
                    WHEN w.status = 'closed' THEN LEAST(wl.planned_qty, wl.good_qty + GREATEST(wl.rework_qty - wl.rework_done, 0) + COALESCE((SELECT SUM(rl.rejected_qty - rl.rework_qty - rl.seconds_qty - rl.scrap_pcs) FROM wo_receipt_lines rl JOIN wo_receipts rc ON rc.id = rl.receipt_id WHERE rc.wo_id = wl.wo_id AND rl.variant_id = wl.variant_id), 0))
                    ELSE wl.planned_qty END) AS q
                  FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id WHERE w.plan_id = ? AND wl.plan_line_id IS NOT NULL GROUP BY wl.plan_line_id) x ON x.lid = l.id
            SET l.released_qty = COALESCE(x.q, 0) WHERE l.plan_id = ?", [$cancelledWo, $planId, $planId]);
    }

    /** Fabric came in on a PO line linked to a plan: it is held for the plan (up to what the plan still needs). */
    public static function onFabricReceived(int $planFabricId, int $locationId, float $qty): void
    {
        if ($qty <= 0) return;
        $f = Database::fetch('SELECT f.*, p.status, p.revision FROM plan_fabrics f JOIN school_production_plans p ON p.id = f.plan_id WHERE f.id = ?', [$planFabricId]);
        if (!$f || (int)$f['revision'] === 0 || in_array($f['status'], ['closed', 'cancelled'], true)) return;
        $planId = (int)$f['plan_id'];
        $fid = (int)$f['fabric_variant_id'];
        $st = null;
        foreach (self::fabricStatus($planId) as $s) if ($s['id'] === $planFabricId) $st = $s;
        if (!$st) return;
        $room = round($st['pending_m'] - $st['held_m'], 3);
        $add = min($qty, max(0.0, $room), self::freeForPlan($planId, $fid, $locationId) - self::ownHold($planId, $fid, $locationId));
        if ($add > 0) self::addHold($planId, $fid, $locationId, $add);
    }

    /** A receipt on a plan-linked PO line was cancelled: the plan no longer holds what it brought in. */
    public static function onReceiptCancelled(int $planFabricId, int $locationId, float $qty): void
    {
        $f = Database::fetch('SELECT plan_id, fabric_variant_id FROM plan_fabrics WHERE id = ?', [$planFabricId]);
        if (!$f || $qty <= 0) return;
        $own = self::ownHold((int)$f['plan_id'], (int)$f['fabric_variant_id'], $locationId);
        if ($own > 0) self::addHold((int)$f['plan_id'], (int)$f['fabric_variant_id'], $locationId, -min($own, $qty));
    }

    /** Let go of everything the plan holds (closed or cancelled): stock counted and fabric held go back to everyone. */
    public static function letGo(int $planId): void
    {
        Database::execute('DELETE FROM plan_stock_allocations WHERE plan_id = ?', [$planId]);
        Database::execute('DELETE FROM plan_fabric_holds WHERE plan_id = ?', [$planId]);
        Database::execute('DELETE FROM plan_trim_holds WHERE plan_id = ?', [$planId]);
    }
}
