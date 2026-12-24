<?php
declare(strict_types=1);

/**
 * IN-03 Replenishment Planner — see low stock before it sells out and choose
 * transfer, production or purchase. Checks (blueprint IN-03, BR-04, BR-05):
 *   • the 20-piece warning is configurable per SKU / location (reorder_rules),
 *     with the business default from Settings where no rule exists
 *   • in-transit, open work orders and open POs are counted before a supply
 *     action is proposed, so nothing is ordered twice
 *   • fabric can take ~60 days: a purchase proposal carries the supplier lead
 *     time, and a production ETA waits for fabric when fabric is short
 *   • sales speed (meeting 2): per size and location, pieces sold in the last
 *     `velocity_days` give a daily rate and the days the stock will last; the list
 *     is sorted by fewest days left, and the suggested quantity covers
 *     `cover_days_target` days (or the reorder rule's target, whichever is more)
 */
class ReplenishController
{
    // GET /replenishment?view=low|demand|supply&location_id=&search=
    public function index(Request $request): void
    {
        $view = (string)$request->query('view', 'low');
        $loc = (int)$request->query('location_id', 0);
        $search = trim((string)$request->query('search', ''));
        $type = (string)$request->query('item_type', '');
        $school = (int)$request->query('school_id', 0);
        $item = (int)$request->query('item_id', 0);
        if ($loc) Scope::assert($request, $loc);
        $data = match ($view) {
            'demand' => $this->demand($request, $loc, $search, $type, $school, $item),
            'supply' => $this->supply($request, $loc, $search, $type, $school, $item),
            default  => self::lowRows($request->user, $loc, $search, $type, $school, $item),
        };
        Response::success($data);
    }

    private static function itemFilters(string $type, int $school, int $item, array &$params): string
    {
        $where = '';
        if (in_array($type, Stock::ITEM_TYPES, true)) { $where .= ' AND i.item_type = ?'; $params[] = $type; }
        if ($school) { $where .= ' AND i.school_id = ?'; $params[] = $school; }
        if ($item) { $where .= ' AND i.id = ?'; $params[] = $item; }
        return $where;
    }

    /**
     * The low-stock rows with their proposal. Public for Material Planning (PR-05), whose "reorder" demand is the level
     * each row wants on the shelf (`target_level`), so both planners read low stock the same way. $user limits the
     * locations; ['all_locations' => 1] sees every one.
     */
    public static function lowRows(?array $user, int $loc = 0, string $search = '', string $type = '', int $school = 0, int $item = 0): array
    {
        $params = [];
        $lowPcs = Settings::num('default_low_stock_pcs', 20);
        $lowM = Settings::num('default_low_stock_m', 100);
        // Sales speed (meeting 2): how many a day leave each location, measured over the last `velocity_days`.
        // L finishing in 2 days while M lasts 10 is only visible as days of cover, not as a single reorder level.
        $velDays = max(1, (int)Settings::num('velocity_days', 14));
        $coverTarget = max(1, (int)Settings::num('cover_days_target', 7));
        $vparams = [$velDays];
        $vwhere = '';
        if ($loc) { $vwhere .= ' AND location_id = ?'; $vparams[] = $loc; }
        $velocity = "(SELECT variant_id, location_id, -SUM(qty) AS sold FROM stock_movements
                       WHERE movement_type IN ('pos_sale','dispatch') AND bucket = 'on_hand' AND qty < 0 AND moved_at >= NOW() - INTERVAL ? DAY$vwhere
                       GROUP BY variant_id, location_id) vel";
        $eligible = "l.type IN ('warehouse','shop','stall','school','samples') AND l.tracks_stock = 1
                    AND l.is_active = 1 AND i.is_active = 1 AND v.is_active = 1 AND i.stock_tracked = 1";
        $vendorJoin = "LEFT JOIN vendor_items vi ON vi.id = (
            SELECT candidate.id FROM vendor_items candidate JOIN parties supplier ON supplier.id = candidate.supplier_id
             WHERE candidate.variant_id = v.id AND supplier.is_active = 1
             ORDER BY candidate.preferred DESC, candidate.lead_days IS NULL, candidate.lead_days, candidate.id LIMIT 1)
            LEFT JOIN parties vp ON vp.id = vi.supplier_id";
        $where = " WHERE $eligible";
        if ($loc) { $where .= ' AND b.location_id = ?'; $params[] = $loc; }
        if ($search !== '') { $where .= ' AND (i.name LIKE ? OR v.variant_sku LIKE ? OR s.name LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%"); }
        $where .= Scope::sql($user, 'b.location_id', $params);
        $where .= self::itemFilters($type, $school, $item, $params);
        $rows = Database::fetchAll(
            "SELECT b.variant_id, b.location_id, l.name AS location_name, l.type AS location_type, v.variant_sku, v.size, i.id AS item_id, i.school_id, i.name AS item_name,
                    i.item_type, i.sourcing, i.uom, s.name AS school_name, 1 AS has_balance,
                    SUM(b.on_hand) - SUM(b.reserved) AS available, SUM(b.reserved) AS reserved, SUM(b.in_transit) AS in_transit,
                    MAX(COALESCE(rr.min_qty, IF(i.uom = 'm', $lowM, $lowPcs))) AS min_qty, MAX(rr.target_qty) AS target_qty,
                    MAX(rr.preferred_source) AS preferred_source, MAX(rr.supplier_lead_days) AS rule_lead_days, MAX(rr.safety_days) AS safety_days, MAX(rr.id) AS rule_id,
                    MAX(vi.lead_days) AS vendor_lead_days, MAX(vi.moq * COALESCE(vi.conversion_factor, 1)) AS vendor_moq, MAX(vi.supplier_id) AS supplier_id, MAX(vp.name) AS supplier_name,
                    COALESCE(MAX(vel.sold), 0) AS sold_qty
               FROM stock_balances b
               JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = b.location_id
               LEFT JOIN schools s ON s.id = i.school_id
               $vendorJoin
               LEFT JOIN reorder_rules rr ON rr.variant_id = b.variant_id AND rr.location_id = b.location_id AND rr.is_active = 1
                    AND (rr.season_from IS NULL OR rr.season_from <= CURDATE()) AND (rr.season_to IS NULL OR rr.season_to >= CURDATE())
               LEFT JOIN $velocity ON vel.variant_id = b.variant_id AND vel.location_id = b.location_id
              $where
              GROUP BY b.variant_id, b.location_id
             HAVING available <= min_qty
                 OR sold_qty > 0
                 OR EXISTS (SELECT 1 FROM plan_fabric_holds h JOIN school_production_plans p ON p.id = h.plan_id
                             WHERE h.fabric_variant_id = b.variant_id AND h.location_id = b.location_id AND " . ProductionPlans::IN_FORCE . ")
                 OR EXISTS (SELECT 1 FROM work_orders w
                             WHERE w.fabric_variant_id = b.variant_id AND w.fabric_source_location_id = b.location_id
                               AND w.status IN " . Mrp::OPEN_WO . " AND w.issue_kind = 'fabric' AND w.current_stage = 'cutting')
                 OR EXISTS (SELECT 1 FROM wo_trim_lines tl JOIN work_orders w ON w.id = tl.wo_id
                             WHERE tl.variant_id = b.variant_id AND w.fabric_source_location_id = b.location_id
                               AND w.status IN " . Mrp::OPEN_WO . ")
              ORDER BY sold_qty DESC, available LIMIT 3000", array_merge($vparams, $params)
        );
        // Rules for variants that never had stock at that location are low by definition.
        $rp = [];
        $rwhere = " WHERE $eligible AND rr.is_active = 1
            AND (rr.season_from IS NULL OR rr.season_from <= CURDATE()) AND (rr.season_to IS NULL OR rr.season_to >= CURDATE())
            AND NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.variant_id = rr.variant_id AND b.location_id = rr.location_id)";
        if ($loc) { $rwhere .= ' AND rr.location_id = ?'; $rp[] = $loc; }
        $rwhere .= Scope::sql($user, 'rr.location_id', $rp);
        $rwhere .= self::itemFilters($type, $school, $item, $rp);
        if ($search !== '') {
            $rwhere .= ' AND (i.name LIKE ? OR v.variant_sku LIKE ? OR s.name LIKE ?)';
            array_push($rp, "%$search%", "%$search%", "%$search%");
        }
        $rows = array_merge($rows, Database::fetchAll(
            "SELECT rr.variant_id, rr.location_id, l.name AS location_name, l.type AS location_type, v.variant_sku, v.size, i.id AS item_id, i.school_id, i.name AS item_name,
                    i.item_type, i.sourcing, i.uom, s.name AS school_name, 0 AS has_balance, 0 AS available, 0 AS reserved, 0 AS in_transit, rr.min_qty, rr.target_qty,
                    rr.preferred_source, rr.supplier_lead_days AS rule_lead_days, rr.safety_days, rr.id AS rule_id, 0 AS sold_qty,
                    vi.lead_days AS vendor_lead_days, vi.moq * COALESCE(vi.conversion_factor, 1) AS vendor_moq, vi.supplier_id, vp.name AS supplier_name
               FROM reorder_rules rr JOIN item_variants v ON v.id = rr.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = rr.location_id
               LEFT JOIN schools s ON s.id = i.school_id $vendorJoin $rwhere LIMIT 200", $rp
        ));

        // An order waits here for a size this place never stocked and has no rule for.
        $wp = [];
        $wwhere = " WHERE $eligible AND so.status IN ('confirmed','to_produce','ready','part_dispatched') AND sl.qty - sl.reserved_qty - sl.dispatched_qty > 0 AND sl.fit_type = 'standard'
            AND NOT EXISTS (SELECT 1 FROM stock_balances b WHERE b.variant_id = sl.variant_id AND b.location_id = so.fulfil_location_id)
            AND NOT EXISTS (SELECT 1 FROM reorder_rules rr WHERE rr.variant_id = sl.variant_id AND rr.location_id = so.fulfil_location_id AND rr.is_active = 1)";
        if ($loc) { $wwhere .= ' AND so.fulfil_location_id = ?'; $wp[] = $loc; }
        $wwhere .= Scope::sql($user, 'so.fulfil_location_id', $wp);
        $wwhere .= self::itemFilters($type, $school, $item, $wp);
        if ($search !== '') {
            $wwhere .= ' AND (i.name LIKE ? OR v.variant_sku LIKE ? OR s.name LIKE ?)';
            array_push($wp, "%$search%", "%$search%", "%$search%");
        }
        $rows = array_merge($rows, Database::fetchAll(
            "SELECT sl.variant_id, so.fulfil_location_id AS location_id, l.name AS location_name, l.type AS location_type, v.variant_sku, v.size, i.id AS item_id, i.school_id, i.name AS item_name,
                    i.item_type, i.sourcing, i.uom, s.name AS school_name, 0 AS has_balance, 0 AS available, 0 AS reserved, 0 AS in_transit, 0 AS min_qty, 0 AS target_qty,
                    NULL AS preferred_source, NULL AS rule_lead_days, NULL AS safety_days, NULL AS rule_id, 0 AS sold_qty,
                    MAX(vi.lead_days) AS vendor_lead_days, MAX(vi.moq * COALESCE(vi.conversion_factor, 1)) AS vendor_moq, MAX(vi.supplier_id) AS supplier_id, MAX(vp.name) AS supplier_name
               FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = so.fulfil_location_id
               LEFT JOIN schools s ON s.id = i.school_id $vendorJoin $wwhere GROUP BY sl.variant_id, so.fulfil_location_id LIMIT 200", $wp
        ));

        $matVids = [];
        foreach ($rows as $r) {
            if (in_array($r['item_type'], ['fabric', 'accessory'], true)) $matVids[] = (int)$r['variant_id'];
        }
        $matStock = $matVids ? Mrp::materialStock($matVids) : [];
        $unresMat = $matVids ? Mrp::unreservedWoCommitments($matVids) : [];
        $matLoc = [];
        foreach ($matStock as $mVid => $ms) {
            foreach ($ms['by_location'] ?? [] as $ml) $matLoc[$mVid][(int)$ml['location_id']] = $ml;
        }

        $warehouseParams = [];
        $warehouses = Database::fetchAll("SELECT id, name FROM locations WHERE type = 'warehouse' AND tracks_stock = 1 AND is_active = 1"
            . Scope::sql($user, 'id', $warehouseParams) . ' ORDER BY id', $warehouseParams);
        $out = [];
        $fast = 0;
        $inStock = self::daysInStock($rows, $velDays);
        foreach ($rows as $r) {
            $r = Cast::row($r, ['available', 'reserved', 'in_transit', 'min_qty', 'target_qty', 'sold_qty', 'vendor_moq'], [], ['variant_id', 'location_id', 'item_id', 'school_id', 'rule_lead_days', 'safety_days', 'rule_id', 'supplier_id', 'vendor_lead_days', 'has_balance']);
            $vid = $r['variant_id'];
            $locId = $r['location_id'];
            $excess = 0.0;
            if (in_array($r['item_type'], ['fabric', 'accessory'], true)) {
                $locEntry = $matLoc[$vid][$locId] ?? null;
                if ($locEntry !== null) {
                    $r['available'] = $locEntry['free'];
                    $excess = $locEntry['unissued_excess'] ?? 0.0;
                    $r['held_for_plans'] = $locEntry['held'];
                    $r['unissued_committed'] = $locEntry['unissued_committed'];
                } else {
                    $unissued = $unresMat[$vid][$locId] ?? 0.0;
                    $r['available'] = 0.0;
                    $excess = $unissued;
                    $r['held_for_plans'] = 0.0;
                    $r['unissued_committed'] = $unissued;
                }
            }
            $belowMin = $r['available'] <= $r['min_qty'];
            $velThreshold = max($coverTarget, (int)($r['rule_lead_days'] ?? $r['vendor_lead_days'] ?? 0) + (int)($r['safety_days'] ?? 0));
            $belowVel = $r['sold_qty'] > 0 && $r['available'] * ($inStock[$vid . '-' . $locId] ?? $velDays) < $r['sold_qty'] * $velThreshold;
            if ($r['has_balance'] && !$belowMin && !$belowVel && $excess <= 0) continue;
            // Days of cover = what is free ÷ what leaves per day. Nothing sold in the window → no speed to judge by.
            // Only the days it was there to be sold count: 5 gone in 2 days is a faster seller than 5 gone in 10.
            $days = $inStock[$vid . '-' . $locId] ?? $velDays;
            $rate = $r['sold_qty'] / $days;
            $r['days_in_stock'] = $days;
            $r['daily_rate'] = round($rate, 2);
            $r['velocity_days'] = $velDays;
            $r['days_cover'] = $rate > 0 ? round(max(0, $r['available']) / $rate, 1) : null;
            $r['fast_mover'] = $r['days_cover'] !== null && $r['days_cover'] < $coverTarget;
            $r['cover_text'] = self::coverText($r['days_cover'], $rate, $velDays, $r['available'], $r['uom']);
            if ($r['fast_mover']) $fast++;
            $r['open_orders'] = (float)Database::value(
                "SELECT COALESCE(SUM(GREATEST(sl.qty - sl.reserved_qty - sl.dispatched_qty, 0)),0) FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id
                  WHERE sl.variant_id = ? AND so.fulfil_location_id = ? AND so.status IN ('confirmed','to_produce','ready','part_dispatched')", [$vid, $locId]);
            $supply = self::supplyFor($vid, $locId);
            $r['supply_in_progress'] = $supply;
            // The reorder rule's target (or the default of twice the minimum while it is under the minimum), and what the sales speed asks for.
            $ruleTarget = $r['target_qty'] ?? ($belowMin ? max($r['min_qty'] * 2, $r['min_qty'] + 1) : 0);
            $speedTarget = $rate * max($coverTarget, ($r['rule_lead_days'] ?? $r['vendor_lead_days'] ?? 0) + ($r['safety_days'] ?? 0));
            $target = max($ruleTarget, $speedTarget);
            $r['target_level'] = $r['uom'] === 'm' ? round($target, 3) : ceil($target);
            $r['velocity_need'] = round(max(0, $speedTarget - $r['available']), 3);
            $need = round(max(0, $target - $r['available'] + $excess - $supply['total'] + $r['open_orders']), 3);
            $r['suggested_qty'] = $r['uom'] === 'm' ? $need : ceil($need);
            unset($r['has_balance']);
            $out[] = $r + ['_need' => $need];
        }
        // Fewest days left first (the fast seller before the slow one); rows with no sales speed follow, emptiest against their minimum first.
        usort($out, function ($a, $b) {
            $an = $a['days_cover'] === null;
            $bn = $b['days_cover'] === null;
            if ($an !== $bn) return $an <=> $bn;
            if (!$an && $a['days_cover'] !== $b['days_cover']) return $a['days_cover'] <=> $b['days_cover'];
            $ra = $a['min_qty'] > 0 ? $a['available'] / $a['min_qty'] : 0;
            $rb = $b['min_qty'] > 0 ? $b['available'] / $b['min_qty'] : 0;
            return $ra <=> $rb ?: strcmp($a['location_name'] . $a['item_name'], $b['location_name'] . $b['item_name']);
        });
        $out = array_slice($out, 0, 500);
        // The place that runs out first is served first, and what it takes is no longer there for the next one.
        $given = [];
        // A list of one shop sees only itself: ask the list of every place what the shops before it take from the warehouse.
        $before = [];
        $own = [];
        if ($out && ($loc || Scope::sql($user, 'x', $own) !== '')) {
            $taken = [];
            foreach (self::lowRows(['all_locations' => 1], 0, $search, $type, $school, $item)['rows'] as $f) {
                $before[$f['id']] = $taken[$f['variant_id']] ?? [];
                if ($f['proposed_action'] === 'transfer') $taken[$f['variant_id']][$f['source_location_id']] = ($taken[$f['variant_id']][$f['source_location_id']] ?? 0.0) + $f['action_qty'];
            }
        }
        foreach ($out as &$r) {
            $need = $r['_need'];
            unset($r['_need']);
            $vid = $r['variant_id'];
            [$action, $eta, $note, $sourceId, $actionQty] = $need > 0 ? self::propose($r, $warehouses, $before[$vid . '-' . $r['location_id']] ?? $given[$vid] ?? []) : ['none', null, 'Supply already in progress covers the shortfall', null, 0];
            if ($action === 'transfer') $given[$vid][$sourceId] = ($given[$vid][$sourceId] ?? 0.0) + $actionQty;
            $r['proposed_action'] = $need <= 0 ? 'none' : $action;
            $r['eta'] = $need <= 0 ? null : $eta;
            $r['note'] = $need <= 0 ? 'Supply already in progress covers the shortfall' : $note;
            $r['source_location_id'] = $sourceId;
            $r['action_qty'] = $actionQty;
            $r['uncovered_after_action'] = round(max(0, $r['suggested_qty'] - $actionQty), 3);
            $r['id'] = $vid . '-' . $r['location_id'];
        }
        unset($r);
        $buy = $loc ? [] : self::runningOut($user, $rows, $inStock, $velDays, $coverTarget);
        return ['rows' => $out, 'running_out' => $buy, 'counts' => ['low' => count($out), 'fast' => $fast, 'running_out' => count($buy)], 'velocity_days' => $velDays, 'cover_days_target' => $coverTarget];
    }

    /** Days in the window on which the place had some of it (at least one). @return array<string,int> "variant-location" => days */
    private static function daysInStock(array $rows, int $window): array
    {
        $sold = array_filter($rows, fn($r) => (float)$r['sold_qty'] > 0);
        $out = [];
        foreach (array_chunk($sold, 300) as $part) {
            $vids = array_values(array_unique(array_map(fn($r) => (int)$r['variant_id'], $part)));
            $in = Database::placeholders($vids);
            $now = [];
            foreach (Database::fetchAll("SELECT variant_id, location_id, SUM(on_hand) AS q FROM stock_balances WHERE variant_id IN ($in) GROUP BY variant_id, location_id", $vids) as $b) $now[$b['variant_id'] . '-' . $b['location_id']] = (float)$b['q'];
            $moves = [];
            foreach (Database::fetchAll("SELECT variant_id, location_id, DATE(moved_at) AS d, SUM(qty) AS net, SUM(IF(qty > 0, qty, 0)) AS came FROM stock_movements
                WHERE variant_id IN ($in) AND bucket = 'on_hand' AND moved_at >= CURDATE() - INTERVAL ? DAY GROUP BY variant_id, location_id, DATE(moved_at)", [...$vids, $window]) as $m) {
                $moves[$m['variant_id'] . '-' . $m['location_id']][$m['d']] = [(float)$m['net'], (float)$m['came']];
            }
            foreach ($part as $r) {
                $k = $r['variant_id'] . '-' . $r['location_id'];
                $end = $now[$k] ?? 0.0;
                $days = 0;
                for ($i = 0; $i < $window; $i++) {
                    [$net, $came] = $moves[$k][date('Y-m-d', strtotime("-$i days"))] ?? [0.0, 0.0];
                    $start = $end - $net;
                    if ($end > 0.0005 || $start > 0.0005 || $came > 0) $days++;
                    $end = $start;
                }
                $out[$k] = max(1, $days);
            }
        }
        return $out;
    }

    /**
     * Moving pieces between our own places does not help when all of them together run out before new goods can come.
     * @return list<array> items to buy or make now, the soonest to run out first
     */
    private static function runningOut(?array $user, array $rows, array $inStock, int $window, int $coverTarget): array
    {
        $all = [];
        foreach ($rows as $r) {
            if ((float)$r['sold_qty'] <= 0) continue;
            $a = &$all[(int)$r['variant_id']];
            $a ??= ['row' => $r, 'rate' => 0.0, 'sold' => 0.0];
            $a['rate'] += (float)$r['sold_qty'] / ($inStock[$r['variant_id'] . '-' . $r['location_id']] ?? $window);
            $a['sold'] += (float)$r['sold_qty'];
            unset($a);
        }
        $out = [];
        foreach ($all as $vid => $a) {
            $r = $a['row'];
            if (in_array($r['item_type'], ['fabric', 'accessory'], true)) continue;   // planned from what is to be made (Material Planning)
            $made = ($r['sourcing'] ?? 'manufactured') !== 'purchased';
            $lead = (int)($r['rule_lead_days'] ?? $r['vendor_lead_days'] ?? ($made ? 14 + (int)Settings::num('default_buffer_days', 7) : Settings::num('default_lead_days', 60)));
            $p = [$vid];
            $have = Database::fetch("SELECT COALESCE(SUM(b.on_hand - b.reserved + b.in_transit + b.preparation), 0) AS q FROM stock_balances b JOIN locations l ON l.id = b.location_id WHERE b.variant_id = ? AND l.type IN ('warehouse','shop','stall','school')" . Scope::sql($user, 'b.location_id', $p), $p);
            $free = (float)$have['q'];
            $coming = (float)Database::value('SELECT COALESCE(SUM(GREATEST(wl.planned_qty - wl.good_qty, 0)),0) FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id WHERE wl.variant_id = ? AND w.status IN ' . Mrp::OPEN_WO, [$vid])
                + (float)Database::value("SELECT COALESCE(SUM(GREATEST(pl.qty - pl.received_qty, 0)),0) FROM purchase_order_lines pl JOIN purchase_orders po ON po.id = pl.po_id WHERE pl.variant_id = ? AND po.status IN ('ordered','part_received')", [$vid]);
            $days = $a['rate'] > 0 ? max(0.0, $free) / $a['rate'] : INF;
            $until = $lead + (int)($r['safety_days'] ?? 0);
            // One or two stray sales are no trend.
            if ($a['sold'] < 3 || $days >= $until) continue;
            $qty = ceil(max(0.0, $a['rate'] * ($until + $coverTarget) - $free - $coming));
            if ($qty <= 0) continue;
            $out[] = ['variant_id' => $vid, 'variant_sku' => $r['variant_sku'], 'item_name' => $r['item_name'], 'size' => $r['size'], 'uom' => $r['uom'], 'school_name' => $r['school_name'], 'available' => round($free, 3), 'coming' => round($coming, 3),
                'daily_rate' => round($a['rate'], 2), 'days_cover' => round($days, 1), 'lead_days' => $lead, 'action' => $made ? 'production' : 'purchase', 'qty' => $qty, 'supplier_id' => $r['supplier_id'] ?? null, 'supplier_name' => $r['supplier_name'] ?? null,
                'note' => sprintf('All our places together last about %s day%s; new goods need about %d days.', Stock::fmt(round($days, 1)), round($days, 1) == 1.0 ? '' : 's', $lead)];
        }
        usort($out, fn($x, $y) => $x['days_cover'] <=> $y['days_cover']);
        return array_slice($out, 0, 100);
    }

    /** "sells out in ~2 days" — the sentence the shop owner reads. */
    private static function coverText(?float $days, float $rate, int $velDays, float $available, string $uom): string
    {
        if ($days === null) return "No sales in the last $velDays days";
        $per = Stock::fmt(round($rate, 2)) . ' ' . ($uom === 'm' ? 'm' : 'pcs') . ' a day';
        if ($available <= 0) return "Sold out — sells about $per";
        if ($days < 1) return "Sells out today ($per)";
        $d = max(1, (int)round($days));
        return 'Sells out in ~' . $d . ' day' . ($d === 1 ? '' : 's') . " ($per)";
    }

    /** [action, eta, note] — transfer when the warehouse has it free, else production for garments/kits, else purchase. */
    private static function propose(array $r, array $warehouses, array $given = []): array
    {
        $lead = (int)($r['rule_lead_days'] ?? $r['vendor_lead_days'] ?? Settings::num('default_lead_days', 60));
        $buffer = (int)Settings::num('default_buffer_days', 7);
        $warehouse = (int)($warehouses[0]['id'] ?? 0);
        $source = null;
        $best = 0.0;
        $isMaterial = in_array($r['item_type'], ['fabric', 'accessory'], true);
        if (($r['preferred_source'] ?? 'transfer') === 'transfer') {
            foreach ($warehouses as $candidate) {
                if ((int)$candidate['id'] === $r['location_id']) continue;
                $free = $isMaterial
                    ? Mrp::freeMaterialAtLocation((int)$r['variant_id'], (int)$candidate['id'])
                    : Stock::available($r['variant_id'], (int)$candidate['id']);
                // less what a more urgent place is told to take, and transfers already asked for but not sent
                $free -= ($given[(int)$candidate['id']] ?? 0.0) + self::askedFor((int)$r['variant_id'], (int)$candidate['id'], null);
                if ($free > $best) { $source = $candidate; $best = $free; }
            }
        }
        $needed = $r['suggested_qty'];
        if ($source !== null) {
            return ['transfer', date('Y-m-d', strtotime('+2 days')), $source['name'] . ' has ' . Stock::fmt($best) . ' ' . $r['uom'] . ' free',
                (int)$source['id'], min($needed, $r['uom'] === 'm' ? $best : floor($best))];
        }
        $buyQty = max($needed, (float)($r['vendor_moq'] ?? 0));
        if ($r['uom'] !== 'm') $buyQty = ceil($buyQty);
        $purchase = ['purchase', date('Y-m-d', strtotime("+$lead days")), "Supplier lead time about $lead days", null, $buyQty];
        // Where the item comes from (brief v2 FG-01): bought ready-made → buy it; made → make it; both → make it when it has a
        // cutting standard, otherwise buy it. A reorder rule that names purchase always buys.
        $sourcing = (string)($r['sourcing'] ?? 'manufactured');
        if (in_array($r['item_type'], ['garment', 'cut_kit'], true) && $sourcing !== 'purchased' && ($r['preferred_source'] ?? '') !== 'purchase') {
            $schoolId = !empty($r['school_id']) ? (int)$r['school_id'] : null;
            $est = BomController::estimateFor((int)$r['item_id'], $schoolId, [['size' => (string)$r['size'], 'qty' => (float)$r['suggested_qty']]], null);
            if ($est['lines'] && !$est['missing']) {
                $fids = array_column($est['fabrics'], 'variant_id');
                $mat = Mrp::materialStock($fids);
                $shortParts = [];
                $needParts = [];
                foreach ($est['fabrics'] as $f) {
                    $needM = (float)$f['metres'];
                    $fabricFree = $mat[(int)$f['variant_id']]['warehouse'] ?? 0.0;
                    $needParts[] = Stock::fmt($needM) . ' m';
                    if ($fabricFree + 0.0004 < $needM) {
                        $shortParts[] = Stock::fmt($needM - $fabricFree) . ' m';
                    }
                }
                if (!$shortParts) {
                    return ['production', date('Y-m-d', strtotime('+' . (14 + $buffer) . ' days')), 'Fabric on hand for ' . implode(' + ', $needParts), $warehouse ?: null, $needed];
                }
                // FR-040: no impossible production dates — wait for fabric first.
                return ['production', date('Y-m-d', strtotime('+' . ($lead + 14 + $buffer) . ' days')), 'Fabric short by ' . implode(' + ', $shortParts) . " — buy fabric first (about $lead days)", $warehouse ?: null, $needed];
            }
            if ($sourcing === 'both') return $purchase;
            return ['production', null, 'No BOM for this size yet — define one in BOM & Consumption', $warehouse ?: null, $needed];
        }
        return $purchase;
    }

    /** Pieces on transfers that were asked for and not sent yet, from or to a place. */
    private static function askedFor(int $variantId, ?int $from, ?int $to): float
    {
        return (float)Database::value('SELECT COALESCE(SUM(GREATEST(tl.requested_qty - tl.dispatched_qty, 0)), 0) FROM stock_transfer_lines tl JOIN stock_transfers t ON t.id = tl.transfer_id
            WHERE tl.variant_id = ? AND t.' . ($from !== null ? 'from' : 'to') . "_location_id = ? AND t.status IN ('requested','approved')", [$variantId, $from ?? $to]);
    }

    /** What is already on its way to a variant at a location: in transit, open work orders, open POs (aligned with Mrp). */
    public static function supplyFor(int $variantId, int $locationId): array
    {
        $buckets = Stock::totals($variantId, $locationId);
        $transit = $buckets['in_transit'];
        $preparation = $buckets['preparation'];
        $v = Stock::variant($variantId);
        $asked = self::askedFor($variantId, null, $locationId);
        $avail = in_array($v['item_type'], ['fabric', 'accessory'], true)
            ? Mrp::freeMaterialAtLocation($variantId, $locationId)
            : $buckets['available'];
        $wo = (float)Database::value(
            'SELECT COALESCE(SUM(GREATEST(wl.planned_qty - wl.good_qty, 0)),0) FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id
              WHERE wl.variant_id = ? AND w.receipt_location_id = ? AND w.status IN ' . Mrp::OPEN_WO, [$variantId, $locationId]);
        $openPos = Mrp::openPos([$variantId], $locationId);
        $committedPo = round(array_sum(array_column($openPos[$variantId] ?? [], 'open_qty')), 3);
        $reqSup = Mrp::requisitionAndDraftSupply([$variantId], $locationId)[$variantId] ?? [];
        $draftPo = (float)($reqSup['draft_pos'] ?? 0.0);
        $approvedReq = (float)($reqSup['approved_requisitions'] ?? 0.0);
        $submittedReq = (float)($reqSup['submitted_requisitions'] ?? 0.0);
        return ['available' => $avail, 'in_transit' => $transit, 'transfers_asked' => $asked, 'preparation' => $preparation, 'work_orders' => $wo,
            'purchase_orders' => $committedPo, 'draft_purchase_orders' => $draftPo,
            'approved_requisitions' => $approvedReq, 'submitted_requisitions' => $submittedReq,
            'total' => round($transit + $asked + $preparation + $wo + $committedPo + $approvedReq, 3)];
    }

    /** Open demand: confirmed sales-order lines not yet covered by reserve or dispatch. */
    private function demand(Request $request, int $loc, string $search, string $type, int $school, int $item): array
    {
        $params = [];
        $where = " WHERE so.status IN ('confirmed','to_produce','ready','part_dispatched') AND sl.qty > sl.reserved_qty + sl.dispatched_qty";
        if ($search !== '') { $where .= ' AND (i.name LIKE ? OR v.variant_sku LIKE ? OR p.name LIKE ? OR so.so_no LIKE ?)'; array_push($params, "%$search%", "%$search%", "%$search%", "%$search%"); }
        $where .= Scope::sql($request->user, 'so.fulfil_location_id', $params);
        if ($loc) { $where .= ' AND so.fulfil_location_id = ?'; $params[] = $loc; }
        $where .= self::itemFilters($type, $school, $item, $params);
        $rows = Cast::rows(Database::fetchAll(
            "SELECT CONCAT(so.id, '-', sl.id) AS id, so.id AS so_id, so.so_no, so.channel, so.required_date, p.name AS customer_name, l.name AS location_name,
                    sl.variant_id, v.variant_sku, v.size, i.name AS item_name, i.uom, i.item_type, sl.qty, sl.reserved_qty, sl.dispatched_qty,
                    (sl.qty - sl.reserved_qty - sl.dispatched_qty) AS short_qty,
                    (SELECT COALESCE(SUM(GREATEST(wl.planned_qty - wl.good_qty,0)),0) FROM work_order_lines wl JOIN work_orders w ON w.id = wl.wo_id
                      WHERE w.sales_order_id = so.id AND wl.variant_id = sl.variant_id AND w.status NOT IN ('closed','cancelled','completed')) AS in_production
               FROM sales_order_lines sl JOIN sales_orders so ON so.id = sl.so_id JOIN parties p ON p.id = so.party_id
               JOIN item_variants v ON v.id = sl.variant_id JOIN items i ON i.id = v.item_id JOIN locations l ON l.id = so.fulfil_location_id
              $where ORDER BY so.required_date, so.id LIMIT 500", $params
        ), ['qty', 'reserved_qty', 'dispatched_qty', 'short_qty', 'in_production'], [], ['so_id', 'variant_id']);
        return ['rows' => $rows, 'counts' => ['demand' => count($rows)]];
    }

    /** Supply in progress: transfers in transit, open work orders, open POs. */
    private function supply(Request $request, int $loc, string $search, string $type, int $school, int $item): array
    {
        $p1 = [];
        $w1 = " WHERE t.status IN ('requested','approved','dispatched','part_received')";
        if ($loc) { $w1 .= ' AND t.to_location_id = ?'; $p1[] = $loc; }
        $w1 .= Scope::sql($request->user, 't.to_location_id', $p1);
        $transfers = Database::fetchAll(
            "SELECT CONCAT('T', t.id) AS id, 'transfer' AS kind, t.id AS doc_id, t.transfer_no AS doc_no, t.status, tl.name AS location_name, t.required_date AS eta,
                    (SELECT GROUP_CONCAT(DISTINCT i.name SEPARATOR ', ') FROM stock_transfer_lines x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id WHERE x.transfer_id = t.id) AS items,
                    (SELECT SUM(GREATEST(IF(x.dispatched_qty > 0, x.dispatched_qty, x.requested_qty) - x.received_qty - x.damaged_qty, 0)) FROM stock_transfer_lines x WHERE x.transfer_id = t.id) AS qty
               FROM stock_transfers t JOIN locations tl ON tl.id = t.to_location_id $w1 ORDER BY t.id DESC LIMIT 200", $p1);
        $p2 = [];
        $w2 = " WHERE w.status IN ('draft','released','fabric_issued','in_progress','part_received')";
        if ($loc) { $w2 .= ' AND w.receipt_location_id = ?'; $p2[] = $loc; }
        $w2 .= Scope::sql($request->user, 'w.receipt_location_id', $p2);
        $wos = Database::fetchAll(
            "SELECT CONCAT('W', w.id) AS id, 'work_order' AS kind, w.id AS doc_id, w.wo_no AS doc_no, w.status, rl.name AS location_name, w.due_date AS eta, i.name AS items,
                    (SELECT SUM(GREATEST(planned_qty - good_qty,0)) FROM work_order_lines WHERE wo_id = w.id) AS qty
               FROM work_orders w JOIN items i ON i.id = w.output_item_id JOIN locations rl ON rl.id = w.receipt_location_id $w2 ORDER BY w.due_date LIMIT 200", $p2);
        $p3 = [];
        $w3 = " WHERE po.status IN ('draft','ordered','part_received')";
        if ($loc) { $w3 .= ' AND po.location_id = ?'; $p3[] = $loc; }
        $w3 .= Scope::sql($request->user, 'po.location_id', $p3);
        $pos = Database::fetchAll(
            "SELECT CONCAT('P', po.id) AS id, 'purchase_order' AS kind, po.id AS doc_id, po.po_no AS doc_no, po.status, l.name AS location_name, po.expected_date AS eta,
                    (SELECT GROUP_CONCAT(DISTINCT i.name SEPARATOR ', ') FROM purchase_order_lines pl JOIN item_variants v ON v.id = pl.variant_id JOIN items i ON i.id = v.item_id WHERE pl.po_id = po.id) AS items,
                    (SELECT SUM(GREATEST(qty - received_qty,0)) FROM purchase_order_lines WHERE po_id = po.id) AS qty
               FROM purchase_orders po JOIN locations l ON l.id = po.location_id $w3 ORDER BY po.expected_date LIMIT 200", $p3);
        $p4 = [];
        $w4 = " WHERE r.status IN ('pending_approval','approved','part_converted')";
        if ($loc) { $w4 .= ' AND r.location_id = ?'; $p4[] = $loc; }
        $w4 .= Scope::sql($request->user, 'r.location_id', $p4);
        $reqs = Database::fetchAll(
            "SELECT CONCAT('R', r.id) AS id, 'requisition' AS kind, r.id AS doc_id, r.req_no AS doc_no, r.status, l.name AS location_name,
                    r.needed_by AS eta, NULL AS items, NULL AS qty
               FROM purchase_requisitions r JOIN locations l ON l.id = r.location_id $w4 ORDER BY r.needed_by, r.id LIMIT 200", $p4);
        $rows = Cast::rows(array_merge($transfers, $wos, $pos, $reqs), ['qty'], [], ['doc_id']);
        $groups = [
            'transfer' => ['stock_transfer_lines', 'transfer_id', 'GREATEST(IF(x.dispatched_qty > 0, x.dispatched_qty, x.requested_qty) - x.received_qty - x.damaged_qty, 0)'],
            'work_order' => ['work_order_lines', 'wo_id', 'GREATEST(x.planned_qty - x.good_qty, 0)'],
            'purchase_order' => ['purchase_order_lines', 'po_id', 'GREATEST(x.qty - x.received_qty - x.rejected_qty, 0)'],
            'requisition' => ['purchase_requisition_lines', 'requisition_id', 'GREATEST(x.qty - x.ordered_qty - x.closed_qty - x.covered_qty, 0)'],
        ];
        $quantities = [];
        $items = [];
        foreach ($groups as $kind => [$table, $key, $expr]) {
            $ids = array_column(array_filter($rows, fn($r) => $r['kind'] === $kind), 'doc_id');
            if (!$ids) continue;
            $p = $ids;
            $filter = self::itemFilters($type, $school, $item, $p);
            foreach (Database::fetchAll("SELECT x.$key AS doc_id, i.uom, SUM($expr) AS qty, GROUP_CONCAT(DISTINCT i.name SEPARATOR ', ') AS names,
                            GROUP_CONCAT(DISTINCT v.variant_sku SEPARATOR ', ') AS skus
                       FROM $table x JOIN item_variants v ON v.id = x.variant_id JOIN items i ON i.id = v.item_id
                      WHERE x.$key IN (" . Database::placeholders($ids) . ") AND $expr > 0$filter GROUP BY x.$key, i.uom", $p) as $line) {
                $quantities[$kind][$line['doc_id']][$line['uom']] = round((float)$line['qty'], 3);
                $items[$kind][$line['doc_id']][] = [$line['names'], $line['skus']];
            }
        }
        $needle = mb_strtolower($search);
        $rows = array_values(array_filter(array_map(function ($r) use ($quantities, $items, $needle) {
            $kind = $r['kind'];
            $id = $r['doc_id'];
            if (empty($quantities[$kind][$id])) return null;
            $r['qty_by_uom'] = $quantities[$kind][$id];
            $r['qty'] = count($r['qty_by_uom']) === 1 ? reset($r['qty_by_uom']) : null;
            $r['items'] = implode(', ', array_column($items[$kind][$id], 0));
            $searchable = $r['doc_no'] . ' ' . $r['items'] . ' ' . implode(' ', array_column($items[$kind][$id], 1));
            if ($needle !== '' && !str_contains(mb_strtolower($searchable), $needle)) return null;
            return $r;
        }, $rows)));
        $prepParams = [];
        $prepScope = Scope::sql($request->user, 'b.location_id', $prepParams);
        if ($loc) { $prepScope .= ' AND b.location_id = ?'; $prepParams[] = $loc; }
        $prepScope .= self::itemFilters($type, $school, $item, $prepParams);
        if ($search !== '') {
            $prepScope .= ' AND (i.name LIKE ? OR v.variant_sku LIKE ?)';
            array_push($prepParams, "%$search%", "%$search%");
        }
        foreach (Database::fetchAll("SELECT b.variant_id, b.location_id, l.name AS location_name, v.variant_sku, i.name AS item_name, i.uom, SUM(b.preparation) AS qty
             FROM stock_balances b JOIN locations l ON l.id = b.location_id JOIN item_variants v ON v.id = b.variant_id JOIN items i ON i.id = v.item_id
            WHERE b.preparation > 0 AND i.stock_tracked = 1$prepScope GROUP BY b.variant_id, b.location_id ORDER BY l.name, i.name LIMIT 200", $prepParams) as $prep) {
            $rows[] = ['id' => 'L' . $prep['variant_id'] . '-' . $prep['location_id'], 'kind' => 'preparation', 'doc_id' => (int)$prep['variant_id'],
                'doc_no' => $prep['variant_sku'], 'status' => 'preparation', 'location_name' => $prep['location_name'], 'location_id' => (int)$prep['location_id'],
                'eta' => null, 'items' => $prep['item_name'], 'qty' => (float)$prep['qty'], 'qty_by_uom' => [$prep['uom'] => (float)$prep['qty']]];
        }
        return ['rows' => $rows, 'counts' => ['supply' => count($rows)]];
    }

    // ── Reorder rules ───────────────────────────────────────────────────────

    // GET /reorder-rules?location_id=
    public function rules(Request $request): void
    {
        $params = [];
        $where = ' WHERE 1 = 1';
        if ($loc = (int)$request->query('location_id', 0)) { $where .= ' AND r.location_id = ?'; $params[] = $loc; }
        if ($search = trim((string)$request->query('search', ''))) {
            $where .= ' AND (i.name LIKE ? OR v.variant_sku LIKE ?)';
            array_push($params, "%$search%", "%$search%");
        }
        $where .= Scope::sql($request->user, 'r.location_id', $params);
        [$rows, $pg] = ListQuery::run($request,
            'r.*, l.name AS location_name, v.variant_sku, v.size, i.name AS item_name, i.uom',
            'FROM reorder_rules r JOIN locations l ON l.id = r.location_id JOIN item_variants v ON v.id = r.variant_id JOIN items i ON i.id = v.item_id' . $where,
            $params, ['location' => 'l.name', 'item' => 'i.name'], 'location');
        Response::paginated(Cast::rows($rows, ['min_qty', 'target_qty'], ['is_active'], ['location_id', 'variant_id', 'safety_days', 'supplier_lead_days']), $pg);
    }

    // POST /reorder-rules — create or replace the rule for (location, variant).
    public function saveRule(Request $request): void
    {
        $in = new Input($request->body());
        $data = [
            'location_id'        => $in->int('location_id', true, 1, PHP_INT_MAX, 'Location'),
            'variant_id'         => $in->int('variant_id', true, 1, PHP_INT_MAX, 'SKU / size'),
            'min_qty'            => $in->num('min_qty', true, 0, 99999999, 'Minimum qty'),
            'target_qty'         => $in->num('target_qty', false, 0),
            'safety_days'        => $in->int('safety_days', false, 0, 365),
            'supplier_lead_days' => $in->int('supplier_lead_days', false, 0, 365),
            'season_from'        => $in->date('season_from', false),
            'season_to'          => $in->date('season_to', false),
            'preferred_source'   => $in->enum('preferred_source', ['transfer', 'production', 'purchase'], false, 'transfer'),
            'is_active'          => $in->bool('is_active', true) ? 1 : 0,
        ];
        $in->done();
        if ($data['target_qty'] !== null && $data['target_qty'] < $data['min_qty']) throw AppException::validation(['target_qty' => 'Target should be at least the minimum']);
        Scope::assert($request, $data['location_id']);
        Stock::variant($data['variant_id']);
        $id = Database::transaction(function () use ($request, $data) {
            $old = Database::fetch('SELECT * FROM reorder_rules WHERE location_id = ? AND variant_id = ? FOR UPDATE', [$data['location_id'], $data['variant_id']]);
            if ($old) {
                Database::update('reorder_rules', $data, ['id' => $old['id']]);
                Audit::log($request, 'reorder_rule_changed', 'reorder_rules', (int)$old['id'], $old, $data);
                return (int)$old['id'];
            }
            $id = Database::insert('reorder_rules', $data);
            Audit::log($request, 'reorder_rule_created', 'reorder_rules', $id, null, $data);
            return $id;
        });
        Response::success(['id' => $id], 'Reorder rule saved', 201);
    }

    // DELETE /reorder-rules/{id}
    public function deleteRule(Request $request): void
    {
        $id = (int)$request->param('id');
        Database::transaction(function () use ($request, $id) {
            $r = Database::fetch('SELECT * FROM reorder_rules WHERE id = ? FOR UPDATE', [$id]);
            if (!$r) throw AppException::notFound('Reorder rule');
            Scope::assert($request, (int)$r['location_id']);
            Database::execute('DELETE FROM reorder_rules WHERE id = ?', [$id]);
            Audit::log($request, 'reorder_rule_deleted', 'reorder_rules', $id, $r, null);
        });
        Response::success(null, 'Rule removed');
    }
}
