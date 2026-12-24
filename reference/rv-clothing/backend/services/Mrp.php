<?php
declare(strict_types=1);

/**
 * PR-d Material requirements planning.
 *
 *   demand      open sales orders (confirmed, not yet dispatched or reserved) · school agreement plans and school production
 *               plans in force (an approved plan's quota replaces the agreement's own estimate for the items it plans) · reorder shortfalls
 *               (read from the Replenishment Planner, ReplenishController::lowRows, so both screens agree)
 *   to make     demand − free finished stock (everywhere but the units, in transit included) − pieces already on open job cards
 *   explode     the cutting standard by size and batch slab (BomController::estimateFor) and the trims BOM
 *   short       material needed − (free at warehouses and units) − open PO quantity
 *
 * Nothing is written; MrpController saves a snapshot when asked.
 */
final class Mrp
{
    public const SOURCES = ['orders', 'agreements', 'reorder'];
    public const OPEN_WO = "('released','fabric_issued','in_progress','part_received')";
    private const OPEN_SO = "('confirmed','to_produce','ready','part_dispatched')";

    /**
     * @param array{sources?: string[], until?: ?string, school_id?: ?int, agreement_id?: ?int} $o
     * @return array{params: array, make: array, materials: array, warnings: string[], totals: array}
     */
    public static function run(array $o): array
    {
        $sources = array_values(array_intersect(self::SOURCES, $o['sources'] ?? self::SOURCES));
        $until = $o['until'] ?? null;
        $school = $o['school_id'] ?? null;
        $salesOrder = $o['sales_order_id'] ?? null;
        $warnings = [];

        // ── demand: key "variant|school|pattern" ──────────────────────────
        $demand = [];
        $ordersByVariantSchool = [];
        $add = function (int $variantId, ?int $schoolId, string $src, float $qty, ?int $patternId = null) use (&$demand, &$ordersByVariantSchool): void {
            if ($qty <= 0) return;
            $k = $variantId . '|' . ($schoolId ?? 0) . '|' . ($patternId ?? 0);
            $demand[$k] ??= ['variant_id' => $variantId, 'school_id' => $schoolId, 'pattern_id' => $patternId, 'orders' => 0.0, 'agreements' => 0.0, 'reorder' => 0.0];
            $demand[$k][$src] += $qty;
            if ($src === 'orders') {
                $ok = $variantId . '|' . ($schoolId ?? 0);
                $ordersByVariantSchool[$ok] = ($ordersByVariantSchool[$ok] ?? 0.0) + $qty;
            }
        };
        if (in_array('orders', $sources, true)) {
            $p = [];
            $sql = "SELECT sl.variant_id, COALESCE(so.school_id, i.school_id) AS school_id, sl.pattern_id, SUM(GREATEST(sl.qty - sl.dispatched_qty - sl.reserved_qty, 0)) AS q
                      FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id
                     WHERE so.status IN " . self::OPEN_SO . " AND i.item_type IN ('garment','cut_kit') AND i.sourcing <> 'purchased'";   // bought ready-made: purchased, not made (FG-01)
            if ($until) { $sql .= ' AND so.required_date <= ?'; $p[] = $until; }
            if ($school) { $sql .= ' AND COALESCE(so.school_id, i.school_id) = ?'; $p[] = $school; }
            if ($salesOrder) { $sql .= ' AND so.id = ?'; $p[] = $salesOrder; }
            foreach (Database::fetchAll($sql . ' GROUP BY sl.variant_id, COALESCE(so.school_id, i.school_id), sl.pattern_id', $p) as $r) {
                $add((int)$r['variant_id'], $r['school_id'] !== null ? (int)$r['school_id'] : null, 'orders', (float)$r['q'], $r['pattern_id'] !== null ? (int)$r['pattern_id'] : null);
            }
        }
        if (in_array('agreements', $sources, true)) {
            $p = [];
            $sql = "SELECT id FROM school_agreements WHERE status = 'active' AND end_date >= CURDATE()";
            if ($until) { $sql .= ' AND start_date <= ?'; $p[] = $until; }
            if ($school) { $sql .= ' AND school_id = ?'; $p[] = $school; }
            if (!empty($o['agreement_id'])) { $sql .= ' AND id = ?'; $p[] = (int)$o['agreement_id']; }
            $fromAgreements = [];
            $aids = Database::fetchColumn($sql . ' ORDER BY id', $p);
            // School production plans in force: their approved quota is the demand for the items they plan.
            $pp = [];
            $psql = 'SELECT p.id, p.school_id FROM school_production_plans p WHERE ' . ProductionPlans::IN_FORCE;
            if ($school) { $psql .= ' AND p.school_id = ?'; $pp[] = $school; }
            if (!empty($o['agreement_id'])) {
                $psql .= ' AND p.school_id = (SELECT school_id FROM school_agreements WHERE id = ?) AND (p.agreement_id = ? OR p.agreement_id IS NULL)';
                $pp[] = (int)$o['agreement_id'];
                $pp[] = (int)$o['agreement_id'];
            }
            $planned = []; // school => item => true
            foreach (Database::fetchAll($psql . ' ORDER BY p.id DESC', $pp) as $pl) {
                foreach (Database::fetchAll("SELECT l.item_id, l.variant_id, SUM(l.approved_qty) AS q FROM plan_lines l JOIN items i ON i.id = l.item_id
                                              WHERE l.plan_id = ? AND i.item_type IN ('garment','cut_kit') GROUP BY l.item_id, l.variant_id", [(int)$pl['id']]) as $r) {
                    $planned[(int)$pl['school_id']][(int)$r['item_id']] = true;
                    $k = (int)$r['variant_id'] . '|' . (int)$pl['school_id'];
                    $fromAgreements[$k] = ($fromAgreements[$k] ?? 0) + (float)$r['q'];
                }
            }
            foreach ($aids as $aid) {
                $plan = SchoolHubController::planFor(SchoolHubController::loadAgreement((int)$aid));
                foreach ($plan['lines'] as $l) {
                    if (!in_array($l['item_type'], ['garment', 'cut_kit'], true) || !$l['sizes']) continue;
                    if (Database::value('SELECT sourcing FROM items WHERE id = ?', [(int)$l['item_id']]) === 'purchased') continue; // bought ready-made
                    if (isset($planned[(int)$plan['school_id']][(int)$l['item_id']])) continue; // the school's school job card already counts it
                    // The school's expected pieces split over sizes the way it bought before (even when there is no history).
                    $vids = array_column($l['sizes'], 'variant_id');
                    $sold = self::soldBefore((int)$plan['school_id'], $vids);
                    $w = [];
                    foreach ($vids as $vid) $w[$vid] = (float)($sold[$vid] ?? 0);
                    if (array_sum($w) <= 0) $w = array_map(fn() => 1.0, $w);
                    foreach (SchoolHubController::apportion((float)$l['expected'], $w, true) as $vid => $q) {
                        $k = $vid . '|' . $plan['school_id'];
                        $fromAgreements[$k] = ($fromAgreements[$k] ?? 0) + $q;
                    }
                }
            }
            foreach ($fromAgreements as $k => $q) {
                [$vid, $sid] = array_map('intval', explode('|', $k));
                // An order of the same school for the same size is part of what the agreement expects: do not count it twice.
                $q -= $ordersByVariantSchool[$k] ?? 0;
                $add($vid, $sid ?: null, 'agreements', (float)$q, null);
            }
        }
        if (in_array('reorder', $sources, true)) {
            // The Replenishment Planner's own reading of low stock (IN-03: reorder rules, the default level and sales speed),
            // so the two planners agree: each low garment row adds the level it wants on the shelf; netting below then
            // takes off the free stock (in transit included) and what is already on job cards. Rows the planner would
            // buy rather than make are left out.
            foreach (ReplenishController::lowRows(['user_id' => 0, 'all_locations' => 1])['rows'] as $r) {
                if (!in_array($r['item_type'], ['garment', 'cut_kit'], true) || $r['proposed_action'] === 'purchase') continue;
                $sid = Database::value('SELECT school_id FROM items WHERE id = ?', [$r['item_id']]);
                $sid = $sid !== null ? (int)$sid : null;
                if ($school && $sid !== (int)$school) continue;
                $add((int)$r['variant_id'], $sid, 'reorder', (float)$r['target_level'], null);
            }
        }

        // ── net: free finished stock and pieces already on job cards ───────
        $variantIds = array_values(array_unique(array_map(fn($d) => $d['variant_id'], $demand)));
        $free = self::freeStock($variantIds);
        [$wip, $wipByDemand] = self::inJobCards($variantIds, $salesOrder);
        $byVariant = [];
        foreach ($demand as $k => $d) $byVariant[$d['variant_id']][] = $k;
        $groups = []; // "item|school|pattern" => lines
        $make = [];
        foreach ($byVariant as $vid => $keys) {
            $v = Stock::variant($vid);
            $total = 0.0;
            $weights = [];
            foreach ($keys as $k) {
                $d = $demand[$k];
                $gross = $d['orders'] + $d['agreements'] + $d['reorder'];
                $total += $gross;
                $weights[$k] = max(0.0, $gross - ($wipByDemand[$k] ?? 0.0));
            }
            $net = (float)max(0, ceil(round($total - ($free[$vid] ?? 0) - ($wip[$vid] ?? 0), 6)));
            $share = SchoolHubController::apportion($net, $weights, true);
            $row = [
                'item_id' => (int)$v['item_id'], 'item_name' => $v['name'], 'variant_id' => $vid, 'size' => $v['size'], 'label' => $v['label'], 'uom' => $v['uom'],
                'demand_orders' => 0.0, 'demand_agreements' => 0.0, 'demand_reorder' => 0.0, 'demand' => round($total, 3),
                'free_stock' => round($free[$vid] ?? 0, 3), 'in_jobcards' => round($wip[$vid] ?? 0, 3), 'to_make' => $net,
                'schools' => [], 'pattern_id' => null, 'pattern_ids' => [], 'default_unit_location_id' => null, 'default_job_rate' => null,
                'metres' => 0.0, 'fabric_variant_id' => null, 'fabric_label' => null, 'no_standard' => false, 'release_allocations' => [],
                'production_plans' => [], 'mrp_to_make' => 0.0,
            ];
            $schoolIds = [];
            $patternIds = [];
            foreach ($keys as $k) {
                $d = $demand[$k];
                $row['demand_orders'] += $d['orders'];
                $row['demand_agreements'] += $d['agreements'];
                $row['demand_reorder'] += $d['reorder'];
                if ($d['school_id']) {
                    $schoolIds[] = (int)$d['school_id'];
                    $row['schools'][$d['school_id']] = (string)Database::value('SELECT name FROM schools WHERE id = ?', [$d['school_id']]);
                }
                if ($d['pattern_id']) $patternIds[(int)$d['pattern_id']] = true;
                if (($share[$k] ?? 0) > 0) {
                    $groups[$v['item_id'] . '|' . ($d['school_id'] ?? 0) . '|' . ($d['pattern_id'] ?? 0)][] = ['variant_id' => $vid, 'size' => (string)($v['size'] ?? ''), 'qty' => (float)$share[$k]];
                }
            }
            $row['schools'] = array_values($row['schools']);
            $pIds = array_keys($patternIds);
            $row['pattern_ids'] = $pIds;
            $row['pattern_id'] = count($pIds) === 1 ? $pIds[0] : null;
            $primarySchool = $schoolIds ? $schoolIds[0] : null;
            $row['default_job_rate'] = Costing::lastJobRate((int)$v['item_id'], $primarySchool, $row['pattern_id']);
            $defUnit = Database::value(
                "SELECT w.unit_location_id FROM work_orders w JOIN locations u ON u.id = w.unit_location_id
                  WHERE w.status <> 'cancelled' AND u.type = 'unit' AND u.is_active = 1 AND w.output_item_id = ?
                  ORDER BY (w.pattern_id <=> ?) DESC, (w.school_id <=> ?) DESC, w.id DESC LIMIT 1",
                [(int)$v['item_id'], $row['pattern_id'], $primarySchool]
            );
            $row['default_unit_location_id'] = $defUnit !== null && $defUnit !== false ? (int)$defUnit : null;
            $make[$vid] = $row;
        }

        // ── explode with the cutting standards and the trims BOM ───────────
        $need = []; // material variant id => ['fabric'|'trim' => qty]
        $schoolPlans = [];
        // Assign matching patterns first so a line without a pattern cannot use their quota ahead of them.
        uksort($groups, fn($a, $b) => str_ends_with($a, '|0') <=> str_ends_with($b, '|0'));
        foreach ($groups as $gk => $lines) {
            [$itemId, $schoolId, $patternId] = array_map('intval', explode('|', $gk));
            if ($schoolId) {
                $schoolPlans[$schoolId] ??= self::schoolPlanCapacities($schoolId, $salesOrder, !empty($o['agreement_id']) ? (int)$o['agreement_id'] : null);
                foreach ($schoolPlans[$schoolId] as &$plan) {
                    foreach ($lines as $i => $l) {
                        if ($lines[$i]['qty'] <= 0) continue;
                        $vid = $l['variant_id'];
                        foreach ($plan['capacity'][$vid] ?? [] as $pid => $left) {
                            if ($patternId && $patternId !== $pid) continue;
                            $covered = min($lines[$i]['qty'], $left);
                            if ($covered <= 0) continue;
                            $allocation = &$make[$vid]['production_plans'][$plan['id']];
                            $allocation ??= ['id' => $plan['id'], 'plan_no' => $plan['plan_no'], 'qty' => 0.0];
                            $allocation['qty'] += $covered;
                            unset($allocation);
                            $plan['capacity'][$vid][$pid] -= $covered;
                            $lines[$i]['qty'] -= $covered;
                        }
                    }
                }
                unset($plan);
                $lines = array_values(array_filter($lines, fn($l) => $l['qty'] > 0));
            }
            if (!$lines) continue;
            $est = BomController::estimateFor($itemId, $schoolId ?: null, $lines, null, $patternId ?: null);
            $metresBySize = [];
            foreach ($est['lines'] as $el) $metresBySize[(string)$el['size']] = $el;
            foreach ($lines as $l) {
                $row = &$make[$l['variant_id']];
                $row['mrp_to_make'] += $l['qty'];
                $el = $metresBySize[$l['size']] ?? null;
                $row['release_allocations'][] = [
                    'school_id' => $schoolId ?: null, 'pattern_id' => $patternId ?: null, 'qty' => $l['qty'],
                    'fabric_variant_id' => $el['fabric_variant_id'] ?? null, 'metres' => $el['metres'] ?? 0.0,
                    'fabrics' => array_values(array_map(fn($c) => [
                        'fabric_variant_id' => (int)$c['fabric_variant_id'],
                        'metres' => (float)$c['metres'],
                    ], $el['components'] ?? [])),
                ];
                if ($el === null) {
                    $row['no_standard'] = true;
                    $warnings[$row['label']] = $row['label'] . ' has no cutting standard — its fabric is not counted. Set it in Cutting Standards.';
                } else {
                    $row['metres'] = round($row['metres'] + $el['metres'], 3);
                    $row['fabric_variant_id'] = $el['fabric_variant_id'];
                }
                unset($row);
            }
            foreach ($est['fabrics'] as $f) $need[$f['variant_id']]['fabric'] = round(($need[$f['variant_id']]['fabric'] ?? 0) + $f['metres'], 3);
            foreach (BomController::trimRequirement($itemId, array_map(fn($l) => ['size' => $l['size'] !== '' ? $l['size'] : null, 'qty' => $l['qty']], $lines), $schoolId ?: null, $patternId ?: null) as $tv => $q) {
                $need[$tv]['trim'] = round(($need[$tv]['trim'] ?? 0) + $q, 3);
            }
        }
        foreach ($make as &$m) {
            $m['fabric_label'] = $m['fabric_variant_id'] ? Stock::variant((int)$m['fabric_variant_id'])['label'] : null;
            $m['production_plans'] = array_values($m['production_plans']);
        }
        unset($m);

        // ── materials against stock, approved requisitions and POs (D-09) ──
        $mids = array_keys($need);
        $avail = self::materialStock($mids);
        $onOrder = self::onOrder($mids);
        $reqSup = self::requisitionAndDraftSupply($mids);
        $materials = [];
        foreach ($need as $mid => $kinds) {
            $v = Stock::variant($mid);
            $needed = round(array_sum($kinds), 3);
            $wh = $avail[$mid]['warehouse'] ?? 0.0;
            $un = $avail[$mid]['unit'] ?? 0.0;
            $prep = $avail[$mid]['preparation'] ?? 0.0;
            $excessCommit = $avail[$mid]['excess_commit'] ?? 0.0;
            $po = $onOrder[$mid]['qty'] ?? 0.0;
            $appReq = $reqSup[$mid]['approved_requisitions'] ?? 0.0;
            $subReq = $reqSup[$mid]['submitted_requisitions'] ?? 0.0;
            $draftPo = $reqSup[$mid]['draft_pos'] ?? 0.0;
            $pipeline = round($subReq + $draftPo, 3);
            $effectiveNeed = round($needed + $excessCommit, 3);
            $short = round(max(0, $effectiveNeed - $wh - $un - $po - $appReq), 3);
            $shortAtWh = round(max(0, $effectiveNeed - $wh - $po - $appReq), 3);
            if ($un > 0.0005 && $wh + 0.0005 < $effectiveNeed) {
                $warnings[] = $v['label'] . ': ' . Stock::fmt($wh) . ' ' . $v['uom'] . ' free at warehouses and ' . Stock::fmt($un) . ' ' . $v['uom'] . ' free at units — source the work card from that unit or return it to a warehouse.';
            }
            $materials[] = [
                'variant_id' => $mid, 'label' => $v['label'], 'uom' => $v['uom'], 'kind' => isset($kinds['fabric']) ? 'fabric' : 'trim', 'needed' => $needed,
                'at_warehouse' => round($wh, 3), 'at_units' => round($un, 3), 'available' => round($wh + $un, 3),
                'preparation' => round($prep, 3),
                'on_order' => round($po, 3), 'next_expected' => $onOrder[$mid]['next'] ?? null,
                'approved_requisitions' => round($appReq, 3), 'submitted_requisitions' => round($subReq, 3),
                'draft_pos' => round($draftPo, 3), 'pipeline' => $pipeline,
                'short' => $short, 'short_at_warehouse' => $shortAtWh,
                'committed_wip' => round($avail[$mid]['committed'] ?? 0, 3),
                'unissued_committed' => round($avail[$mid]['unissued_committed'] ?? 0, 3),
                'held_for_plans' => round($avail[$mid]['held'] ?? 0, 3),
                'by_location' => $avail[$mid]['by_location'] ?? [],
            ];
        }
        usort($materials, fn($a, $b) => [$b['short'] > 0, $a['kind'] === 'fabric' ? 0 : 1, $a['label']] <=> [$a['short'] > 0, $b['kind'] === 'fabric' ? 0 : 1, $b['label']]);
        $makeRows = array_values($make);
        usort($makeRows, fn($a, $b) => [$b['to_make'] > 0, $a['item_name'], $a['variant_id']] <=> [$a['to_make'] > 0, $b['item_name'], $b['variant_id']]);
        return [
            'params' => ['sources' => $sources, 'until' => $until, 'school_id' => $school, 'agreement_id' => $o['agreement_id'] ?? null, 'sales_order_id' => $salesOrder],
            'make' => $makeRows, 'materials' => $materials, 'warnings' => array_values(array_unique($warnings)),
            'units' => ProductionPlans::unitKinds(),
            'totals' => [
                'demand_pcs' => round(array_sum(array_column($makeRows, 'demand')), 3), 'to_make_pcs' => round(array_sum(array_column($makeRows, 'to_make')), 3),
                'material_lines' => count($materials), 'short_lines' => count(array_filter($materials, fn($m) => $m['short'] > 0)),
            ],
        ];
    }

    /**
     * Open work capacity across ALL active approved school job cards of the school (oldest first): approved quota
     * minus what is already finished or currently being made on work cards, plus the cards already tied to this order.
     * @return list<array{id: int, plan_no: string, capacity: array<int, array<int, float>>}>
     */
    private static function schoolPlanCapacities(int $schoolId, ?int $salesOrder, ?int $agreementId = null): array
    {
        $sql = 'SELECT p.id, p.plan_no FROM school_production_plans p WHERE p.school_id = ? AND ' . ProductionPlans::IN_FORCE;
        $params = [$schoolId];
        if ($agreementId) {
            $sql .= ' AND (p.agreement_id = ? OR p.agreement_id IS NULL)';
            $params[] = $agreementId;
        }
        $plans = Database::fetchAll($sql . ' ORDER BY p.id ASC', $params);
        if (!$plans) return [];
        $out = [];
        foreach ($plans as $plan) {
            $planId = (int)$plan['id'];
            $completed = ProductionPlans::completedByLine($planId);
            $otherWip = $salesOrder ? Database::fetchAll(
                'SELECT wl.plan_line_id, SUM(GREATEST(wl.planned_qty - wl.good_qty, 0)) AS qty FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id
                  WHERE w.plan_id = ? AND w.status IN ' . self::OPEN_WO . ' AND NOT (w.sales_order_id <=> ?) GROUP BY wl.plan_line_id',
                [$planId, $salesOrder]
            ) : [];
            $otherWip = array_column($otherWip, 'qty', 'plan_line_id');
            $capacity = [];
            foreach (Database::fetchAll('SELECT id, variant_id, pattern_id, to_make, released_qty FROM plan_lines WHERE plan_id = ? ORDER BY id', [$planId]) as $l) {
                // Finished pieces and work cards in the run have already been deducted from demand.
                $qty = ProductionPlans::pendingQty($l, $completed[$l['id']] ?? 0.0) + (float)($otherWip[$l['id']] ?? 0);
                $vid = (int)$l['variant_id'];
                $pid = (int)$l['pattern_id'];
                $capacity[$vid][$pid] = ($capacity[$vid][$pid] ?? 0.0) + $qty;
            }
            $out[] = ['id' => $planId, 'plan_no' => $plan['plan_no'], 'capacity' => $capacity];
        }
        return $out;
    }

    /** Past completed sales by size for a school (dispatched order lines + counter bills in the last year). */
    private static function soldBefore(int $schoolId, array $variantIds): array
    {
        if (!$variantIds) return [];
        $ph = Database::placeholders($variantIds);
        $out = [];
        foreach (Database::fetchAll(
            "SELECT sl.variant_id, SUM(sl.dispatched_qty) AS q FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id
              WHERE so.school_id = ? AND so.status NOT IN ('draft','cancelled') AND so.order_date >= CURDATE() - INTERVAL 365 DAY AND sl.variant_id IN ($ph) GROUP BY sl.variant_id",
            array_merge([$schoolId], $variantIds)) as $r) $out[(int)$r['variant_id']] = ($out[(int)$r['variant_id']] ?? 0) + (float)$r['q'];
        foreach (Database::fetchAll(
            "SELECT pl.variant_id, SUM(pl.qty) AS q FROM pos_bill_lines pl JOIN pos_bills b ON b.id = pl.bill_id
              WHERE b.school_id = ? AND b.status <> 'void' AND b.billed_at >= CURDATE() - INTERVAL 365 DAY AND pl.variant_id IN ($ph) GROUP BY pl.variant_id",
            array_merge([$schoolId], $variantIds)) as $r) $out[(int)$r['variant_id']] = ($out[(int)$r['variant_id']] ?? 0) + (float)$r['q'];
        return $out;
    }

    /** Free (on hand − reserved) finished stock per variant, every stock location but the units and sample rooms (sample stock is never sold); each location netted before adding. */
    private static function freeStock(array $variantIds): array
    {
        if (!$variantIds) return [];
        $rows = Database::fetchAll(
            "SELECT t.variant_id, SUM(t.q) AS q FROM (
                SELECT b.variant_id, b.location_id, GREATEST(SUM(b.on_hand) - SUM(b.reserved), 0) + SUM(b.in_transit) + SUM(b.preparation) AS q
                  FROM stock_balances b JOIN locations l ON l.id = b.location_id AND l.tracks_stock = 1 AND l.type NOT IN ('unit', 'samples')
                 WHERE b.variant_id IN (" . Database::placeholders($variantIds) . ') GROUP BY b.variant_id, b.location_id) t GROUP BY t.variant_id',
            $variantIds
        );
        return array_column(array_map(fn($r) => ['v' => (int)$r['variant_id'], 'q' => (float)$r['q']], $rows), 'q', 'v');
    }

    private static function inJobCards(array $variantIds, ?int $salesOrderId = null): array
    {
        if (!$variantIds) return [[], []];
        $rows = Database::fetchAll(
            'SELECT wl.variant_id, w.school_id, w.pattern_id, SUM(GREATEST(wl.planned_qty - wl.good_qty, 0)) AS q FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id
              WHERE w.status IN ' . self::OPEN_WO . ' AND wl.variant_id IN (' . Database::placeholders($variantIds) . ')' . ($salesOrderId ? ' AND w.sales_order_id = ?' : '') . ' GROUP BY wl.variant_id, w.school_id, w.pattern_id', $salesOrderId ? array_merge($variantIds, [$salesOrderId]) : $variantIds
        );
        $total = [];
        $byDemand = [];
        foreach ($rows as $r) {
            $vid = (int)$r['variant_id'];
            $q = (float)$r['q'];
            $total[$vid] = ($total[$vid] ?? 0.0) + $q;
            $byDemand[$vid . '|' . (int)$r['school_id'] . '|' . (int)$r['pattern_id']] = $q;
        }
        return [$total, $byDemand];
    }

    /**
     * Unissued material on open work cards (released / in-flight) beyond what is already in wo_reservations.
     * Shared between Mrp and ReplenishController so unreserved job-card needs are never treated as free stock.
     * @return array<int, array<int, float>> variant_id => location_id => unreserved_qty
     */
    public static function unreservedWoCommitments(array $variantIds, ?int $locationId = null): array
    {
        if (!$variantIds) return [];
        $variantIds = array_values(array_unique(array_map('intval', $variantIds)));
        $ph = Database::placeholders($variantIds);
        $out = [];

        $fp = $variantIds;
        $fLoc = '';
        if ($locationId !== null) { $fLoc = ' AND w.fabric_source_location_id = ?'; $fp[] = $locationId; }
        $wantSet = array_flip($variantIds);
        $cutKitWos = [];
        foreach (Database::fetchAll(
            "SELECT w.id, w.issue_kind, w.output_item_id, w.school_id, w.pattern_id, i.item_type,
                    w.fabric_variant_id AS variant_id, w.fabric_source_location_id AS location_id,
                    GREATEST(w.planned_metres - COALESCE(iss.m, 0), 0) AS remaining,
                    COALESCE(res.q, 0) AS reserved
               FROM work_orders w
               JOIN items i ON i.id = w.output_item_id
               LEFT JOIN (
                   SELECT wo_id, variant_id, SUM(metres) AS m FROM wo_issues WHERE kind = 'fabric' GROUP BY wo_id, variant_id
               ) iss ON iss.wo_id = w.id AND iss.variant_id = w.fabric_variant_id
               LEFT JOIN (
                   SELECT wo_id, variant_id, location_id, SUM(open_qty) AS q FROM wo_reservations GROUP BY wo_id, variant_id, location_id
               ) res ON res.wo_id = w.id AND res.variant_id = w.fabric_variant_id AND res.location_id = w.fabric_source_location_id
              WHERE w.status IN " . self::OPEN_WO . "
                AND w.issue_kind = 'fabric'
                AND w.current_stage = 'cutting'
                AND (w.fabric_variant_id IN ($ph) OR i.item_type = 'cut_kit')
                AND w.fabric_source_location_id IS NOT NULL$fLoc",
            $fp
        ) as $r) {
            if ($r['item_type'] === 'cut_kit') {
                $cutKitWos[] = $r;
                continue;
            }
            $u = max(0.0, (float)$r['remaining'] - (float)$r['reserved']);
            if ($u > 0.0004) {
                $vid = (int)$r['variant_id'];
                $loc = (int)$r['location_id'];
                $out[$vid][$loc] = round(($out[$vid][$loc] ?? 0.0) + $u, 3);
            }
        }
        foreach ($cutKitWos as $r) {
            $woId = (int)$r['id'];
            $loc = (int)$r['location_id'];
            $planned = WorkOrderController::plannedFabrics([
                'id' => $woId,
                'issue_kind' => $r['issue_kind'],
                'output_item_id' => (int)$r['output_item_id'],
                'school_id' => $r['school_id'],
                'pattern_id' => $r['pattern_id'],
                'fabric_variant_id' => $r['variant_id'],
                'planned_metres' => (float)Database::value('SELECT planned_metres FROM work_orders WHERE id = ?', [$woId]),
            ]);
            foreach ($planned as $fvid => $reqM) {
                if (!isset($wantSet[$fvid])) continue;
                $issued = (float)Database::value("SELECT COALESCE(SUM(metres), 0) FROM wo_issues WHERE wo_id = ? AND kind = 'fabric' AND variant_id = ?", [$woId, $fvid]);
                $reserved = (float)Database::value('SELECT COALESCE(SUM(open_qty), 0) FROM wo_reservations WHERE wo_id = ? AND variant_id = ? AND location_id = ?', [$woId, $fvid, $loc]);
                $u = max(0.0, max(0.0, $reqM - $issued) - $reserved);
                if ($u > 0.0004) {
                    $out[$fvid][$loc] = round(($out[$fvid][$loc] ?? 0.0) + $u, 3);
                }
            }
        }

        $tp = $variantIds;
        $tLoc = '';
        if ($locationId !== null) { $tLoc = ' AND w.fabric_source_location_id = ?'; $tp[] = $locationId; }
        foreach (Database::fetchAll(
            "SELECT tl.variant_id, w.fabric_source_location_id AS location_id,
                    GREATEST(tl.required_qty - GREATEST(tl.issued_qty - tl.returned_qty, 0), 0) AS remaining,
                    COALESCE(res.q, 0) AS reserved
               FROM wo_trim_lines tl
               JOIN work_orders w ON w.id = tl.wo_id
               LEFT JOIN (
                   SELECT wo_id, variant_id, location_id, SUM(open_qty) AS q FROM wo_reservations GROUP BY wo_id, variant_id, location_id
               ) res ON res.wo_id = w.id AND res.variant_id = tl.variant_id AND res.location_id = w.fabric_source_location_id
              WHERE w.status IN " . self::OPEN_WO . "
                AND tl.variant_id IN ($ph)
                AND w.fabric_source_location_id IS NOT NULL$tLoc",
            $tp
        ) as $r) {
            $u = max(0.0, (float)$r['remaining'] - (float)$r['reserved']);
            if ($u > 0.0004) {
                $vid = (int)$r['variant_id'];
                $loc = (int)$r['location_id'];
                $out[$vid][$loc] = round(($out[$vid][$loc] ?? 0.0) + $u, 3);
            }
        }
        return $out;
    }

    /** @return array<int, array{warehouse: float, unit: float, preparation: float, committed: float, unissued_committed: float, excess_commit: float, held: float, by_location: array}> free fabric / trims at warehouses and at units */
    public static function materialStock(array $ids): array
    {
        if (!$ids) return [];
        $ids = array_values(array_unique(array_map('intval', $ids)));
        $ph = Database::placeholders($ids);
        $holds = [];
        foreach (Database::fetchAll(
            'SELECT h.fabric_variant_id AS vid, h.location_id AS loc, COALESCE(SUM(h.metres), 0) AS q
               FROM plan_fabric_holds h JOIN school_production_plans p ON p.id = h.plan_id
              WHERE h.fabric_variant_id IN (' . $ph . ') AND ' . ProductionPlans::IN_FORCE . '
              GROUP BY h.fabric_variant_id, h.location_id',
            $ids
        ) as $r) {
            $holds[(int)$r['vid']][(int)$r['loc']] = (float)$r['q'];
        }
        $unres = self::unreservedWoCommitments($ids);
        $out = [];
        $seen = [];
        foreach (Database::fetchAll(
            "SELECT b.variant_id, b.location_id, l.name AS location_name, l.type, SUM(b.on_hand) - SUM(b.reserved) AS q, SUM(b.preparation) AS prep
               FROM stock_balances b JOIN locations l ON l.id = b.location_id AND l.tracks_stock = 1 AND l.type IN ('warehouse','unit')
              WHERE b.variant_id IN ($ph) GROUP BY b.variant_id, b.location_id, l.name, l.type",
            $ids
        ) as $r) {
            $vid = (int)$r['variant_id'];
            $loc = (int)$r['location_id'];
            $seen[$vid][$loc] = true;
            $held = $holds[$vid][$loc] ?? 0.0;
            $committed = $r['type'] === 'unit' ? WoReservations::committedAt($vid, $loc) : 0.0;
            $rawFree = max(0.0, (float)$r['q'] - $held - $committed);
            $unissued = $unres[$vid][$loc] ?? 0.0;
            $free = max(0.0, $rawFree - $unissued);
            $excess = max(0.0, $unissued - $rawFree);
            $prep = max(0.0, (float)$r['prep']);
            $out[$vid][$r['type']] = ($out[$vid][$r['type']] ?? 0) + $free;
            $out[$vid]['preparation'] = ($out[$vid]['preparation'] ?? 0) + $prep;
            $out[$vid]['committed'] = ($out[$vid]['committed'] ?? 0) + $committed;
            $out[$vid]['unissued_committed'] = ($out[$vid]['unissued_committed'] ?? 0) + $unissued;
            $out[$vid]['excess_commit'] = ($out[$vid]['excess_commit'] ?? 0) + $excess;
            $out[$vid]['held'] = ($out[$vid]['held'] ?? 0) + $held;
            $out[$vid]['by_location'][] = [
                'location_id' => $loc,
                'location_name' => $r['location_name'],
                'location_type' => $r['type'],
                'free' => round($free, 3),
                'preparation' => round($prep, 3),
                'held' => round($held, 3),
                'committed' => round($committed, 3),
                'unissued_committed' => round($unissued, 3),
                'unissued_excess' => round($excess, 3),
            ];
        }
        foreach ($unres as $vid => $locs) {
            foreach ($locs as $loc => $unissued) {
                if (!empty($seen[$vid][$loc]) || $unissued <= 0) continue;
                $out[$vid]['unissued_committed'] = ($out[$vid]['unissued_committed'] ?? 0) + $unissued;
                $out[$vid]['excess_commit'] = ($out[$vid]['excess_commit'] ?? 0) + $unissued;
            }
        }
        return $out;
    }

    /** Free unheld, uncommitted stock of a material (fabric / accessory) at one location. */
    public static function freeMaterialAtLocation(int $variantId, int $locationId): float
    {
        $mat = self::materialStock([$variantId]);
        foreach ($mat[$variantId]['by_location'] ?? [] as $loc) {
            if ((int)$loc['location_id'] === $locationId) return (float)$loc['free'];
        }
        return 0.0;
    }

    /** D-09: approved uncovered requisitions (netted once) vs submitted requisitions & draft POs (pipeline only), excluding lines dedicated to in-force school plans. */
    public static function requisitionAndDraftSupply(array $ids, ?int $locationId = null): array
    {
        if (!$ids) return [];
        $ph = Database::placeholders($ids);
        $out = [];
        $rp = $ids;
        $rLoc = '';
        if ($locationId !== null) { $rLoc = ' AND r.location_id = ?'; $rp[] = $locationId; }
        foreach (Database::fetchAll(
            "SELECT x.variant_id,
                    COALESCE(SUM(IF(r.status IN ('approved','part_converted'), GREATEST(x.qty - x.ordered_qty - x.closed_qty - x.covered_qty, 0), 0)), 0) AS approved_req,
                    COALESCE(SUM(IF(r.status = 'pending_approval', x.qty, 0)), 0) AS submitted_req
               FROM purchase_requisition_lines x JOIN purchase_requisitions r ON r.id = x.requisition_id
              WHERE x.variant_id IN ($ph) AND r.status IN ('pending_approval','approved','part_converted')$rLoc
                AND NOT EXISTS (
                    SELECT 1 FROM plan_fabrics pf JOIN school_production_plans p ON p.id = pf.plan_id
                     WHERE pf.id = x.plan_fabric_id AND " . ProductionPlans::IN_FORCE . "
                )
                AND NOT EXISTS (
                    SELECT 1 FROM school_production_plans p
                     WHERE p.id = r.plan_id AND " . ProductionPlans::IN_FORCE . '
                )
              GROUP BY x.variant_id',
            $rp
        ) as $r) {
            $vid = (int)$r['variant_id'];
            $out[$vid]['approved_requisitions'] = round((float)$r['approved_req'], 3);
            $out[$vid]['submitted_requisitions'] = round((float)$r['submitted_req'], 3);
        }
        $dp = $ids;
        $dLoc = '';
        if ($locationId !== null) { $dLoc = ' AND po.location_id = ?'; $dp[] = $locationId; }
        foreach (Database::fetchAll(
            "SELECT l.variant_id, COALESCE(SUM(l.qty), 0) AS draft_po
               FROM purchase_order_lines l JOIN purchase_orders po ON po.id = l.po_id
              WHERE po.status = 'draft' AND l.variant_id IN ($ph)$dLoc
                AND NOT EXISTS (
                    SELECT 1 FROM plan_fabrics pf JOIN school_production_plans p ON p.id = pf.plan_id
                     WHERE pf.id = l.plan_fabric_id AND " . ProductionPlans::IN_FORCE . "
                )
                AND NOT EXISTS (
                    SELECT 1 FROM purchase_requisition_lines rl JOIN purchase_requisitions pr ON pr.id = rl.requisition_id
                      JOIN school_production_plans p ON p.id = pr.plan_id
                     WHERE rl.id = l.requisition_line_id AND " . ProductionPlans::IN_FORCE . '
                )
              GROUP BY l.variant_id',
            $dp
        ) as $r) {
            $vid = (int)$r['variant_id'];
            $out[$vid]['draft_pos'] = round((float)$r['draft_po'], 3);
        }
        return $out;
    }

    /**
     * Open unallocated PO quantities per variant (excludes lines allocated to an in-force School Job Card),
     * ordered earliest expected_date first.
     *
     * @param int[] $ids
     * @return array<int, list<array{po_id:int, po_no:string, expected_date:string, open_qty:float}>>
     */
    public static function openPos(array $ids, ?int $locationId = null): array
    {
        if (!$ids) return [];
        $params = $ids;
        $locFilter = '';
        if ($locationId !== null) { $locFilter = ' AND po.location_id = ?'; $params[] = $locationId; }
        $rows = Database::fetchAll(
            "SELECT l.variant_id, po.id AS po_id, po.po_no, po.expected_date, SUM(GREATEST(l.qty - l.received_qty, 0)) AS open_qty
               FROM purchase_order_lines l JOIN purchase_orders po ON po.id = l.po_id
              WHERE po.status IN ('ordered','part_received')
                AND NOT EXISTS (
                    SELECT 1 FROM plan_fabrics pf JOIN school_production_plans p ON p.id = pf.plan_id
                     WHERE pf.id = l.plan_fabric_id AND " . ProductionPlans::IN_FORCE . "
                )
                AND NOT EXISTS (
                    SELECT 1 FROM purchase_requisition_lines rl JOIN purchase_requisitions pr ON pr.id = rl.requisition_id
                      JOIN school_production_plans p ON p.id = pr.plan_id
                     WHERE rl.id = l.requisition_line_id AND " . ProductionPlans::IN_FORCE . '
                )
                AND l.variant_id IN (' . Database::placeholders($ids) . ")$locFilter
              GROUP BY l.variant_id, po.id, po.po_no, po.expected_date
             HAVING open_qty > 0
              ORDER BY po.expected_date ASC, po.id ASC",
            $params
        );
        $out = [];
        foreach ($rows as $r) {
            $out[(int)$r['variant_id']][] = [
                'po_id'         => (int)$r['po_id'],
                'po_no'         => (string)$r['po_no'],
                'expected_date' => (string)$r['expected_date'],
                'open_qty'      => (float)$r['open_qty'],
            ];
        }
        return $out;
    }

    /** @return array<int, array{qty: float, next: ?string}> */
    private static function onOrder(array $ids): array
    {
        $out = [];
        foreach (self::openPos($ids) as $vid => $pos) {
            $out[$vid] = [
                'qty'  => round(array_sum(array_column($pos, 'open_qty')), 3),
                'next' => $pos[0]['expected_date'],
            ];
        }
        return $out;
    }
}
