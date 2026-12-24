<?php
declare(strict_types=1);

/**
 * IN-07 Stock Valuation — what the stock on the shelves is worth, at weighted-average cost (services/Valuation).
 *   GET /stock/valuation?as_of=&location_id=&item_type=&group_by=location|item_type|item|variant&search=&sort=&dir=
 *   GET /stock/valuation/{variantId}?as_of=   the cost build-up of one SKU
 * Value covers costed on-hand, in-transit and preparation stock. QC and uncosted quantities are shown separately.
 */
class ValuationController
{
    private const GROUPS = ['location', 'item_type', 'item', 'variant'];
    private const TYPE_LABELS = ['fabric' => 'Fabric', 'garment' => 'Uniforms', 'cut_kit' => 'Cut kits', 'accessory' => 'Accessories', 'essential' => 'Hostel essentials'];
    private const QUANTITIES = ['qty', 'on_hand', 'in_transit', 'preparation', 'quarantine', 'uncosted_qty'];

    public function index(Request $request): void
    {
        $asOf = self::asOf($request);
        $locId = (int)$request->query('location_id', 0);
        $type = (string)$request->query('item_type', '');
        if ($type !== '' && !isset(self::TYPE_LABELS[$type])) $type = '';
        $group = (string)$request->query('group_by', 'variant');
        if (!in_array($group, self::GROUPS, true)) $group = 'variant';
        $locIds = Scope::locations($request->user);
        if ($locId) {
            Scope::assert($request, $locId);
            $locIds = [$locId];
        }
        $snap = Valuation::snapshot($asOf, $locIds, $type ?: null);

        // Names for every SKU and location in the snapshot.
        $vids = array_values(array_unique(array_column($snap, 'variant_id')));
        $meta = [];
        if ($vids) {
            foreach (Database::fetchAll(
                "SELECT v.id, v.variant_sku, i.id AS item_id, i.name AS item_name, i.item_type, i.uom, " . Stock::LABEL_SQL . " AS label
                   FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id IN (" . Database::placeholders($vids) . ')', $vids) as $m) {
                $meta[(int)$m['id']] = $m;
            }
        }
        $locs = [];
        foreach (Database::fetchAll('SELECT id, name, type FROM locations') as $l) $locs[(int)$l['id']] = $l;

        $search = mb_strtolower(trim((string)$request->query('search', '')));
        $noCost = [];
        $byLoc = [];
        $byType = [];
        $total = 0.0;
        $rowsBy = [];
        $matched = [];
        foreach ($snap as $s) {
            $m = $meta[$s['variant_id']] ?? null;
            if (!$m) continue;
            if ($search !== '' && !str_contains(mb_strtolower($m['label'] . ' ' . $m['variant_sku']), $search)) continue;
            $uom = $m['uom'];
            $matched[$s['variant_id']] = true;
            $uncosted = $s['uncosted_qty'] > 0;
            $total += $s['value'];
            if ($uncosted) $noCost[$s['variant_id']] = true;
            $bl = &$byLoc[$s['location_id']];
            $bl ??= ['location_id' => $s['location_id'], 'name' => $locs[$s['location_id']]['name'] ?? '', 'type' => $locs[$s['location_id']]['type'] ?? '', 'value' => 0.0, 'skus' => 0, 'no_cost_skus' => 0, 'qty_by_uom' => []];
            $bl['value'] += $s['value'];
            $bl['skus']++;
            if ($uncosted) $bl['no_cost_skus']++;
            $bl['qty_by_uom'][$uom] = round(($bl['qty_by_uom'][$uom] ?? 0) + $s['qty'], 3);
            unset($bl);
            $bt = &$byType[$m['item_type']];
            $bt ??= ['key' => $m['item_type'], 'name' => self::TYPE_LABELS[$m['item_type']] ?? $m['item_type'], 'value' => 0.0, 'skus' => [], 'qty_by_uom' => []];
            $bt['value'] += $s['value'];
            $bt['skus'][$s['variant_id']] = true;
            $bt['qty_by_uom'][$uom] = round(($bt['qty_by_uom'][$uom] ?? 0) + $s['qty'], 3);
            unset($bt);

            $key = match ($group) { 'location' => $s['location_id'], 'item_type' => $m['item_type'], 'item' => (int)$m['item_id'], default => $s['variant_id'] };
            $r = &$rowsBy[$key];
            if (!isset($r)) {
                $r = match ($group) {
                    'location' => ['id' => $s['location_id'], 'name' => $locs[$s['location_id']]['name'] ?? '', 'sub' => $locs[$s['location_id']]['type'] ?? '', 'uom' => null],
                    'item_type' => ['id' => $m['item_type'], 'name' => self::TYPE_LABELS[$m['item_type']] ?? $m['item_type'], 'sub' => '', 'uom' => $uom],
                    'item' => ['id' => (int)$m['item_id'], 'name' => $m['item_name'], 'sub' => '', 'uom' => $uom],
                    default => ['id' => $s['variant_id'], 'name' => $m['label'], 'sub' => $m['variant_sku'], 'uom' => $uom],
                } + ['variant_id' => $group === 'variant' ? $s['variant_id'] : null, 'value' => 0.0, 'skus' => [], 'no_cost' => false, 'quantities' => []];
            }
            foreach (self::QUANTITIES as $field) {
                $r['quantities'][$field][$uom] = round(($r['quantities'][$field][$uom] ?? 0) + $s[$field], 3);
            }
            $r['value'] += $s['value'];
            $r['skus'][$s['variant_id']] = true;
            if ($uncosted) $r['no_cost'] = true;
            if ($r['uom'] !== null && $r['uom'] !== $uom) $r['uom'] = '';
            unset($r);
        }
        $rows = [];
        foreach ($rowsBy as $r) {
            $n = count($r['skus']);
            $quantities = [];
            foreach ($r['quantities'] as $field => $byUom) {
                $quantities[$field] = count($byUom) === 1 ? reset($byUom) : null;
                $quantities[$field . '_by_uom'] = $byUom;
            }
            $avg = $group === 'variant'
                ? self::closingAverage($r['value'], $quantities['qty'], $quantities['uncosted_qty'])
                : null;
            $rows[] = [
                'id' => $r['id'], 'name' => $r['name'], 'sub' => $r['sub'], 'uom' => $r['uom'] ?? '', 'variant_id' => $r['variant_id'],
                'cost' => $avg, 'value' => round($r['value'], 2), 'skus' => $n, 'no_cost' => $r['no_cost'],
            ] + $quantities;
        }
        $sortKey = (string)$request->query('sort', 'value');
        $dir = strtolower((string)$request->query('dir', $sortKey === 'name' ? 'asc' : 'desc')) === 'asc' ? 1 : -1;
        usort($rows, function ($a, $b) use ($sortKey, $dir) {
            $c = match ($sortKey) { 'name' => strcasecmp($a['name'], $b['name']), 'qty' => $a['qty'] <=> $b['qty'], 'cost' => ($a['cost'] ?? -1) <=> ($b['cost'] ?? -1), default => $a['value'] <=> $b['value'] };
            return ($c ?: strcasecmp($a['name'], $b['name'])) * $dir;
        });
        [$page, $perPage, $isAll] = ListQuery::paging($request);
        $count = count($rows);
        $slice = $isAll ? $rows : array_slice($rows, ($page - 1) * $perPage, $perPage);
        $locRows = array_values($byLoc);
        usort($locRows, fn($a, $b) => $b['value'] <=> $a['value']);
        foreach ($locRows as &$l) $l['value'] = round($l['value'], 2);
        unset($l);
        $typeRows = array_values(array_map(fn($t) => ['key' => $t['key'], 'name' => $t['name'], 'value' => round($t['value'], 2), 'skus' => count($t['skus']), 'qty_by_uom' => $t['qty_by_uom']], $byType));
        $pg = ['page' => $isAll ? 1 : $page, 'per_page' => $isAll ? $count : $perPage, 'total' => $count, 'total_pages' => $isAll ? 1 : max(1, (int)ceil($count / $perPage)), 'sort' => $sortKey, 'dir' => $dir === 1 ? 'asc' : 'desc'];
        Response::paginated($slice, $pg, 200, ['summary' => [
            'as_of' => $asOf ?? date('Y-m-d'), 'group_by' => $group, 'total_value' => round($total, 2), 'by_location' => $locRows, 'by_item_type' => $typeRows,
            'no_cost_skus' => count($noCost), 'skus' => count($matched),
        ]]);
    }

    // GET /stock/valuation/{variantId}?as_of=
    public function show(Request $request): void
    {
        $vid = (int)$request->param('variantId');
        Stock::variant($vid);
        $asOf = self::asOf($request);
        $locIds = Scope::locations($request->user);
        if ($loc = (int)$request->query('location_id', 0)) {
            Scope::assert($request, $loc);
            $locIds = [$loc];
        }
        $out = Valuation::buildUp($vid, $asOf, $locIds);
        $locs = [];
        $value = 0.0;
        $qty = 0.0;
        $uncosted = 0.0;
        foreach (Valuation::snapshot($asOf, $locIds, null, $vid) as $s) {
            $l = Stock::location($s['location_id']);
            $locs[] = ['name' => $l['name'], 'type' => $l['type']] + $s;
            $value += $s['value'];
            $qty += $s['qty'];
            $uncosted += $s['uncosted_qty'];
        }
        usort($locs, fn($a, $b) => $b['value'] <=> $a['value']);
        if ($qty > 0) $out['avg_cost'] = self::closingAverage($value, $qty, $uncosted);
        Response::success($out + ['locations' => $locs, 'qty' => round($qty, 3), 'value' => round($value, 2), 'uncosted_qty' => round($uncosted, 3)]);
    }

    private static function closingAverage(float $value, float $qty, float $uncosted): ?float
    {
        $costedQty = round($qty - $uncosted, 3);
        return $costedQty > 0 ? round($value / $costedQty, 4) : null;
    }

    private static function asOf(Request $request): ?string
    {
        $d = (string)$request->query('as_of', '');
        if ($d === '') return null;
        if (!preg_match('/^\d{4}-\d{2}-\d{2}$/', $d) || !checkdate((int)substr($d, 5, 2), (int)substr($d, 8, 2), (int)substr($d, 0, 4))) {
            throw AppException::validation(['as_of' => 'Use a date like 2026-04-30']);
        }
        if ($d > date('Y-m-d')) throw AppException::validation(['as_of' => 'The date cannot be in the future']);
        return $d === date('Y-m-d') ? null : $d;
    }
}
