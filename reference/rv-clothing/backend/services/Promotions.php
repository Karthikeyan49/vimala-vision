<?php
declare(strict_types=1);

/**
 * The offers engine (developer brief v2 S1; OFR-01–06; database/026_promotions_orders.sql).
 *
 * Deterministic and pure: the same lines and offers always give the same discounts. The counter runs the same
 * algorithm in TypeScript (frontend/src/lib/pos/promotions.ts) so an offline bill prices exactly as the server does;
 * the server works it out again on sync and flags any difference.
 *
 * Offer types (`promotions.type`):
 *   qty_price  from buy_qty pieces, each eligible piece costs `price`
 *   fixed_n    every buy_qty eligible pieces cost `price` together ("3 shirts for ₹999")
 *   bxgy       buy buy_qty, get get_qty free ("buy 1 get 1"): with "get" items, the free pieces are those; else the
 *              cheapest of each group of buy_qty + get_qty
 *   percent    `percent` off each eligible piece
 *   amount     `amount` off each eligible piece (never below zero)
 *   mix_match  buy_qty "buy" pieces with get_qty "get" pieces for `price` together ("2 shirts + 1 pant for ₹1,499")
 *
 * Rules (brief v2 D5):
 *   • No stacking unless an offer is marked stackable: a piece taken by an offer is not used by another.
 *   • Each round the offer giving the largest benefit goes first (ties: priority, then id), so each piece gets its
 *     best single offer. An offer applies once per bill (as many groups as fit, up to max_per_bill).
 *   • Groups take the dearest pieces first; in "buy X get Y" the cheapest of the group is free.
 *   • A piece with a cashier discount or a changed price takes an offer only if the offer combines.
 *   • The benefit of a group is shared over its pieces in proportion to their price, so a return reverses exactly
 *     that piece's share; when a return breaks a group, the pieces kept lose their offer (clawback()).
 *   • Set parts take no offer. Fractional lines can take a percent or amount offer, with the amount scaled to their quantity.
 */
final class Promotions
{
    public const POS_CHANNELS = ['retail', 'stall', 'school'];
    public const TYPES = ['qty_price' => 'Quantity price', 'fixed_n' => 'N for a price', 'bxgy' => 'Buy X get Y', 'percent' => 'Percent off',
                          'amount' => 'Amount off', 'mix_match' => 'Mix and match'];

    /**
     * @param array $lines  [['key' => mixed, 'variant_id' => int, 'item_id' => int, 'category' => ?string, 'qty' => float, 'rate' => float,
     *                        'manual' => bool (a cashier discount or changed price), 'bundle' => bool]]
     * @param array $offers active offers for the context (see forContext()), each with 'items' => [['role','item_id','variant_id','category']]
     * @return array{lines: array<int, array{promotion_id: ?int, promo_discount: float}>, applied: array<int, array{promotion_id:int, name:string, benefit:float, groups:int}>}
     */
    public static function apply(array $lines, array $offers): array
    {
        $units = [];
        foreach (array_values($lines) as $li => $l) {
            $q = (float)$l['qty'];
            if (!empty($l['bundle']) || $q <= 0) continue;
            $isFractional = abs($q - round($q)) > 0.0001;
            $base = [
                'line' => $li,
                'variant_id' => (int)$l['variant_id'],
                'item_id' => (int)$l['item_id'],
                'category' => mb_strtolower(trim((string)($l['category'] ?? ''))),
                'disc' => 0.0,
                'manual' => !empty($l['manual']),
                'used' => [],
                'all_stackable' => true,
            ];
            if ($isFractional) {
                $units[] = $base + ['k' => 0, 'qty' => round($q, 3), 'fractional' => true, 'price' => round($q * (float)$l['rate'], 2)];
            } else {
                for ($k = 0; $k < (int)round($q); $k++) {
                    $units[] = $base + ['k' => $k, 'qty' => 1.0, 'fractional' => false, 'price' => round((float)$l['rate'], 2)];
                }
            }
        }
        usort($offers, fn($a, $b) => [(int)$a['priority'], (int)$a['id']] <=> [(int)$b['priority'], (int)$b['id']]);
        $done = [];
        $applied = [];
        $byUnitOffer = [];
        for ($round = 0; $round < count($offers); $round++) {
            $best = null;
            foreach ($offers as $o) {
                if (isset($done[(int)$o['id']])) continue;
                $r = self::evaluate($o, $units);
                if ($r['benefit'] > 0.004 && ($best === null || $r['benefit'] > $best['r']['benefit'] + 0.004)) $best = ['o' => $o, 'r' => $r];
            }
            if ($best === null) break;
            $o = $best['o'];
            $done[(int)$o['id']] = true;
            foreach ($best['r']['alloc'] as $ui => $d) {
                $units[$ui]['disc'] = round($units[$ui]['disc'] + $d, 2);
                $units[$ui]['used'][] = (int)$o['id'];
                if (empty($o['stackable'])) $units[$ui]['all_stackable'] = false;
                $byUnitOffer[$ui][(int)$o['id']] = ($byUnitOffer[$ui][(int)$o['id']] ?? 0) + $d;
            }
            $applied[] = ['promotion_id' => (int)$o['id'], 'name' => (string)$o['name'], 'benefit' => round($best['r']['benefit'], 2), 'groups' => $best['r']['groups']];
        }
        $out = [];
        foreach (array_values($lines) as $li => $l) $out[$li] = ['promotion_id' => null, 'promo_discount' => 0.0];
        $lineOffer = [];
        foreach ($units as $ui => $u) {
            if ($u['disc'] <= 0) continue;
            $out[$u['line']]['promo_discount'] = round($out[$u['line']]['promo_discount'] + $u['disc'], 2);
            foreach ($byUnitOffer[$ui] ?? [] as $oid => $d) $lineOffer[$u['line']][$oid] = ($lineOffer[$u['line']][$oid] ?? 0) + $d;
        }
        foreach ($lineOffer as $li => $per) {
            arsort($per);
            $out[$li]['promotion_id'] = (int)array_key_first($per);
        }
        return ['lines' => $out, 'applied' => $applied];
    }

    /** One offer on the pieces still open to it: the benefit, each piece's share and the number of groups. */
    private static function evaluate(array $o, array $units): array
    {
        $none = ['benefit' => 0.0, 'alloc' => [], 'groups' => 0];
        $buy = [];
        $get = [];
        $items = $o['items'] ?? [];
        $hasGet = (bool)array_filter($items, fn($i) => ($i['role'] ?? 'buy') === 'get');
        $allowFractional = in_array($o['type'], ['percent', 'amount'], true);
        foreach ($units as $ui => $u) {
            if ($u['used'] && (empty($o['stackable']) || !$u['all_stackable'])) continue;
            if ($u['manual'] && empty($o['combines'])) continue;
            if ($u['fractional'] && !$allowFractional) continue;
            if (self::matches($items, 'buy', $u)) $buy[] = $ui;
            if ($hasGet && self::matches($items, 'get', $u)) $get[] = $ui;
        }
        $after = fn(int $ui) => round($units[$ui]['price'] - $units[$ui]['disc'], 2);
        // Dearest first; ties by bill order, so the result never depends on anything but the input.
        $desc = function (array $pool) use ($units, $after): array {
            usort($pool, fn($a, $b) => [$after($b), $units[$a]['line'], $units[$a]['k']] <=> [$after($a), $units[$b]['line'], $units[$b]['k']]);
            return $pool;
        };
        $buy = $desc($buy);
        $get = $desc($get);
        $max = isset($o['max_per_bill']) && $o['max_per_bill'] !== null ? max(0, (int)$o['max_per_bill']) : PHP_INT_MAX;
        $X = max(1, (int)$o['buy_qty']);
        $Y = max(0, (int)$o['get_qty']);
        $alloc = [];
        $groups = 0;
        switch ($o['type']) {
            case 'percent':
            case 'amount':
                foreach (array_slice($buy, 0, $max === PHP_INT_MAX ? null : $max) as $ui) {
                    $p = $after($ui);
                    $d = $o['type'] === 'percent' ? round($p * (float)$o['percent'] / 100, 2) : min($p, round((float)$o['amount'] * $units[$ui]['qty'], 2));
                    if ($d > 0) { $alloc[$ui] = $d; $groups++; }
                }
                break;
            case 'qty_price':
                if (count($buy) < $X) return $none;
                foreach (array_slice($buy, 0, $max === PHP_INT_MAX ? null : $max) as $ui) {
                    $d = round($after($ui) - (float)$o['price'], 2);
                    if ($d > 0) { $alloc[$ui] = $d; $groups++; }
                }
                break;
            case 'fixed_n':
                for ($g = 0; ($g + 1) * $X <= count($buy) && $groups < $max; $g++) {
                    $grp = array_slice($buy, $g * $X, $X);
                    $sum = array_sum(array_map($after, $grp));
                    if ($sum - (float)$o['price'] <= 0.004) continue;
                    $alloc += self::share($grp, round($sum - (float)$o['price'], 2), $after);
                    $groups++;
                }
                break;
            case 'bxgy':
                if ($hasGet) {
                    // Buy X of the "buy" items, get Y of the "get" items free — without reusing an overlapping unit as both buy and get.
                    $getAsc = array_reverse($get);
                    if (!array_intersect($buy, $get)) {
                        for ($g = 0; ($g + 1) * $X <= count($buy) && ($g + 1) * $Y <= count($getAsc) && $groups < $max; $g++) {
                            $free = array_slice($getAsc, $g * $Y, $Y);
                            $grp = array_merge(array_slice($buy, $g * $X, $X), $free);
                            $benefit = round(array_sum(array_map($after, $free)), 2);
                            if ($benefit <= 0.004) continue;
                            $alloc += self::share($grp, $benefit, $after);
                            $groups++;
                        }
                    } else {
                        foreach (self::pairDisjointGroups($buy, $getAsc, $X, $Y, $max) as [$bGrp, $gGrp]) {
                            $grp = array_merge($bGrp, $gGrp);
                            $benefit = round(array_sum(array_map($after, $gGrp)), 2);
                            if ($benefit <= 0.004) continue;
                            $alloc += self::share($grp, $benefit, $after);
                            $groups++;
                        }
                    }
                } else {
                    // Groups of X + Y, dearest first; the Y cheapest of each group are free.
                    $n = $X + $Y;
                    for ($g = 0; ($g + 1) * $n <= count($buy) && $groups < $max; $g++) {
                        $grp = array_slice($buy, $g * $n, $n);
                        $benefit = round(array_sum(array_map($after, array_slice($grp, $X))), 2);
                        if ($benefit <= 0.004) continue;
                        $alloc += self::share($grp, $benefit, $after);
                        $groups++;
                    }
                }
                break;
            case 'mix_match':
                $need = $hasGet ? $Y : 0;
                if (!$hasGet || !array_intersect($buy, $get)) {
                    for ($g = 0; ($g + 1) * $X <= count($buy) && ($g + 1) * $need <= count($get) && $groups < $max; $g++) {
                        $grp = array_merge(array_slice($buy, $g * $X, $X), $need ? array_slice($get, $g * $need, $need) : []);
                        $sum = array_sum(array_map($after, $grp));
                        if ($sum - (float)$o['price'] <= 0.004) continue;
                        $alloc += self::share($grp, round($sum - (float)$o['price'], 2), $after);
                        $groups++;
                    }
                } else {
                    foreach (self::pairDisjointGroups($buy, $get, $X, $need, $max) as [$bGrp, $gGrp]) {
                        $grp = array_merge($bGrp, $gGrp);
                        $sum = array_sum(array_map($after, $grp));
                        if ($sum - (float)$o['price'] <= 0.004) continue;
                        $alloc += self::share($grp, round($sum - (float)$o['price'], 2), $after);
                        $groups++;
                    }
                }
                break;
        }
        return ['benefit' => round(array_sum($alloc), 2), 'alloc' => $alloc, 'groups' => $groups];
    }

    /**
     * Form disjoint (buy, get) groups when some units match both roles.
     * Reserves enough shared units for both roles while taking preferred units first.
     * @return list<array{0:int[], 1:int[]}>
     */
    private static function pairDisjointGroups(array $buyPref, array $getPref, int $X, int $Y, int $max): array
    {
        $buySet = array_flip($buyPref);
        $getSet = array_flip($getPref);
        $totalUnique = count($buySet + $getSet);
        $maxGroups = $Y > 0
            ? min($max, intdiv(count($buyPref), $X), intdiv(count($getPref), $Y), intdiv($totalUnique, $X + $Y))
            : min($max, intdiv(count($buyPref), $X));
        if ($maxGroups <= 0) return [];
        $buyOnly = $totalUnique - count($getSet);
        $getOnly = $totalUnique - count($buySet);
        $shared = count($buySet) - $buyOnly;
        $used = [];
        $groups = [];
        for ($g = 0; $g < $maxGroups; $g++) {
            $remainingGroups = $maxGroups - $g;
            $sharedNeededForGet = max(0, $remainingGroups * $Y - $getOnly);
            $bGrp = [];
            foreach ($buyPref as $ui) {
                if (count($bGrp) >= $X) break;
                if (isset($used[$ui])) continue;
                if (isset($getSet[$ui])) {
                    if ($shared <= $sharedNeededForGet) continue;
                    $shared--;
                } else {
                    $buyOnly--;
                }
                $bGrp[] = $ui;
                $used[$ui] = true;
            }
            if (count($bGrp) < $X) break;
            $sharedNeededForBuy = max(0, ($remainingGroups - 1) * $X - $buyOnly);
            $gGrp = [];
            foreach ($getPref as $ui) {
                if (count($gGrp) >= $Y) break;
                if (isset($used[$ui])) continue;
                if (isset($buySet[$ui])) {
                    if ($shared <= $sharedNeededForBuy) continue;
                    $shared--;
                } else {
                    $getOnly--;
                }
                $gGrp[] = $ui;
                $used[$ui] = true;
            }
            if (count($gGrp) < $Y) break;
            $groups[] = [$bGrp, $gGrp];
        }
        return $groups;
    }

    /** A group's benefit shared over its pieces by price; the last piece takes the rounding. */
    private static function share(array $grp, float $benefit, callable $after): array
    {
        $total = array_sum(array_map($after, $grp)) ?: 1;
        $out = [];
        $left = $benefit;
        foreach ($grp as $i => $ui) {
            $d = $i === count($grp) - 1 ? round($left, 2) : round($benefit * $after($ui) / $total, 2);
            $out[$ui] = $d;
            $left = round($left - $d, 2);
        }
        return $out;
    }

    private static function matches(array $items, string $role, array $u): bool
    {
        foreach ($items as $i) {
            if (($i['role'] ?? 'buy') !== $role) continue;
            if (!empty($i['variant_id']) && (int)$i['variant_id'] === $u['variant_id']) return true;
            if (!empty($i['item_id']) && (int)$i['item_id'] === $u['item_id'] && empty($i['variant_id'])) return true;
            if (!empty($i['category']) && empty($i['item_id']) && empty($i['variant_id']) && mb_strtolower(trim((string)$i['category'])) === $u['category']) return true;
        }
        return false;
    }

    /**
     * The offers in force for a sale: active, dated, for the channel, the location and the school (or its group).
     * $all = true: every active offer in its dates for the channel and location, whatever the school (the counter's catalog).
     */
    public static function forContext(string $channel, ?int $locationId, ?int $schoolId, string $date, bool $all = false): array
    {
        if (!in_array($channel, self::POS_CHANNELS, true)) return [];
        $rows = Database::fetchAll("SELECT * FROM promotions WHERE status = 'active' AND starts_on <= ? AND (ends_on IS NULL OR ends_on >= ?) ORDER BY priority, id", [$date, $date]);
        $group = $schoolId ? (int)(Database::value('SELECT group_id FROM schools WHERE id = ?', [$schoolId]) ?? 0) : 0;
        $out = [];
        foreach ($rows as $o) {
            if ($o['channels'] !== null && $o['channels'] !== '' && !in_array($channel, explode(',', $o['channels']), true)) continue;
            if ($o['location_ids'] !== null && trim((string)$o['location_ids']) !== '' && ($locationId === null || !self::inList($o['location_ids'], $locationId, false))) continue;
            if (!$all && ($o['school_ids'] || $o['school_group_ids'])) {
                $ok = ($schoolId && self::inList($o['school_ids'], $schoolId, false)) || ($group && self::inList($o['school_group_ids'], $group, false));
                if (!$ok) continue;
            }
            $out[] = self::cast($o);
        }
        return self::withItems($out);
    }

    /** One offer by id with its items (any status: a return reprices by the offer the bill was sold with). */
    public static function one(int $id): ?array
    {
        $o = Database::fetch('SELECT * FROM promotions WHERE id = ?', [$id]);
        return $o ? self::withItems([self::cast($o)])[0] : null;
    }

    /**
     * A return from a bill sold under offers: the pieces kept lose the offer when the group is broken (D5).
     * $lines: the bill's lines [['id','variant_id','item_id','category','qty','rate','returned_qty','promotion_id','promo_discount','discount'?,'loyalty_discount'?,'original_rate'?,'manual'?]]
     * $returning: line id => qty coming back now. @return float the amount to keep back from the refund
     */
    public static function clawback(array $lines, array $returning, ?array $extraOfferIds = null): float
    {
        $offerIds = [];
        foreach ($lines as $l) {
            if (!empty($l['promotion_id'])) $offerIds[] = (int)$l['promotion_id'];
        }
        foreach ($extraOfferIds ?? [] as $eid) {
            if ((int)$eid > 0) $offerIds[] = (int)$eid;
        }
        $offerIds = array_values(array_unique($offerIds));
        if (!$offerIds) return 0.0;

        // Older POS callers send line ids and offer amounts but omit the original cashier adjustments and set links.
        $lineIds = array_map('intval', array_column($lines, 'id'));
        $posted = [];
        if ($lineIds) {
            foreach (Database::fetchAll('SELECT id, discount, loyalty_discount, original_rate, bundle_ref FROM pos_bill_lines WHERE id IN (' . Database::placeholders($lineIds) . ')', $lineIds) as $row) {
                $posted[(int)$row['id']] = $row;
            }
        }

        $offers = [];
        foreach ($offerIds as $oid) {
            if ($o = self::one($oid)) $offers[] = $o;
        }
        if (!$offers) return 0.0;

        $kept = [];
        $keptDisc = 0.0;
        foreach ($lines as $l) {
            $l += $posted[(int)$l['id']] ?? [];
            $left = round((float)$l['qty'] - (float)$l['returned_qty'] - (float)($returning[(int)$l['id']] ?? 0), 3);
            if ($left <= 0.0005) continue;
            if (!empty($l['promotion_id']) || (float)($l['promo_discount'] ?? 0) > 0) {
                $keptDisc += (float)$l['promo_discount'] / max(0.001, (float)$l['qty']) * $left;
            }
            $manualDisc = isset($l['discount']) ? max(0.0, (float)$l['discount'] - (float)($l['loyalty_discount'] ?? 0)) : 0.0;
            $isManual = !empty($l['manual']) || $manualDisc > 0.004 || !empty($l['original_rate']);
            $kept[] = [
                'key' => $l['id'],
                'variant_id' => (int)$l['variant_id'],
                'item_id' => (int)$l['item_id'],
                'category' => $l['category'],
                'qty' => $left,
                'rate' => (float)$l['rate'],
                'manual' => $isManual,
                'bundle' => !empty($l['bundle']) || !empty($l['bundle_ref']),
            ];
        }
        if (!$kept || $keptDisc <= 0.004) return 0.0;
        $now = array_sum(array_column(self::apply($kept, $offers)['lines'], 'promo_discount'));
        return round(max(0.0, $keptDisc - $now), 2);
    }

    private static function inList(?string $csv, int $id, bool $emptyMeansAll = true): bool
    {
        if ($csv === null || trim($csv) === '') return $emptyMeansAll;
        return in_array($id, array_map('intval', explode(',', $csv)), true);
    }

    private static function cast(array $o): array
    {
        return Cast::row($o, ['price', 'percent', 'amount'], ['stackable', 'combines'], ['id', 'buy_qty', 'get_qty', 'priority', 'max_per_bill', 'version', 'created_by']);
    }

    private static function withItems(array $offers): array
    {
        if (!$offers) return [];
        $ids = array_column($offers, 'id');
        $items = [];
        foreach (Database::fetchAll('SELECT promotion_id, role, item_id, variant_id, category FROM promotion_items WHERE promotion_id IN (' . Database::placeholders($ids) . ') ORDER BY id', $ids) as $i) {
            $items[(int)$i['promotion_id']][] = ['role' => $i['role'], 'item_id' => $i['item_id'] !== null ? (int)$i['item_id'] : null,
                                                  'variant_id' => $i['variant_id'] !== null ? (int)$i['variant_id'] : null, 'category' => $i['category']];
        }
        foreach ($offers as &$o) $o['items'] = $items[$o['id']] ?? [];
        unset($o);
        return $offers;
    }
}
