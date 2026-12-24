<?php
declare(strict_types=1);

/**
 * One price engine (MD-05, blueprint "ONE PRICE ENGINE"). The POS, sales orders
 * and website import all ask here; none keeps its own rate list.
 *
 * A rule applies when it is active, covers the date (valid_from ≤ day ≤ valid_to),
 * matches the item (and the size, when the rule names one), the channel (or is
 * 'all'), the school / party when it names one, and the quantity reaches
 * min_qty. Among those, precedence is clear and fixed (MD-05 check):
 *   1. lowest `priority` number
 *   2. the more specific rule — party, school, school group, size, exact channel
 *   3. highest minimum quantity, latest valid_from, then latest ID
 * No rule and no base rate → no price: an expired price list never sells at zero.
 */
final class Pricing
{
    public const CHANNELS = ['all' => 'All channels', 'retail' => 'Retail shop', 'stall' => 'School stall', 'b2b' => 'B2B / wholesale', 'school' => 'School order', 'online' => 'Online'];
    private const ITEM_SIZE_RATE = "item_size_rate = 1 AND channel = 'all' AND school_id IS NULL AND school_group_id IS NULL AND party_id IS NULL AND min_qty = 0";

    /** The form sets a regular all-channel price rule for a newly added size. */
    public static function createItemSizeRate(Request $request, int $itemId, int $variantId, string $itemName, string $size, float $rate): void
    {
        $suffix = " · $size rate";
        $data = [
            'name' => mb_substr($itemName, 0, 120 - mb_strlen($suffix)) . $suffix,
            'item_id' => $itemId, 'variant_id' => $variantId, 'channel' => 'all',
            'rate' => $rate, 'valid_from' => date('Y-m-d'), 'tax_included' => 1, 'priority' => 100,
            'item_size_rate' => 1, 'approved_by' => (int)$request->user['user_id'],
        ];
        $id = Database::insert('price_rules', $data);
        Audit::log($request, 'price_rule_created', 'price_rules', $id, null, $data);
    }

    /** Current size prices set on the item form, indexed by variant ID. */
    public static function itemSizeRates(int $itemId): array
    {
        $date = date('Y-m-d');
        $rows = Database::fetchAll('SELECT id, variant_id, rate FROM price_rules WHERE item_id = ? AND variant_id IS NOT NULL
              AND is_active = 1 AND valid_from <= ? AND (valid_to IS NULL OR valid_to >= ?) AND ' . self::ITEM_SIZE_RATE .
            ' ORDER BY priority DESC, valid_from ASC, id ASC', [$itemId, $date, $date]);
        return array_column($rows, null, 'variant_id');
    }

    /** The price channel a sales-order channel or a POS location type sells under. */
    public static function channelFor(string $orderChannelOrLocationType): string
    {
        return match ($orderChannelOrLocationType) {
            'shop', 'retail'                 => 'retail',
            'stall'                          => 'stall',
            'school'                         => 'school',
            'wholesale', 'institution'       => 'b2b',
            'website', 'online'              => 'online',
            default                          => 'retail',
        };
    }

    /**
     * @return array{rate:float, rule_id:?int, rule_name:?string, tax_included:bool, discount_cap:?float, tax_rate:float, source:string}|null
     */
    public static function resolve(int $variantId, string $channel, ?int $schoolId = null, ?int $partyId = null, float $qty = 1, ?string $date = null): ?array
    {
        $date ??= date('Y-m-d');
        $v = Database::fetch(
            'SELECT v.id, v.item_id, i.base_rate, i.tax_rate, i.item_type FROM item_variants v JOIN items i ON i.id = v.item_id WHERE v.id = ?',
            [$variantId]
        );
        if (!$v) return null;
        $taxRate = (float)($v['tax_rate'] ?? 0);
        if ($schoolId === null && $partyId !== null && $channel === 'school') {
            $sid = Database::value('SELECT id FROM schools WHERE party_id = ? ORDER BY id LIMIT 1', [$partyId]);
            if ($sid) $schoolId = (int)$sid;
        }
        $groupId = $schoolId ? (int)(Database::value('SELECT group_id FROM schools WHERE id = ?', [$schoolId]) ?? 0) : 0;
        $groupId = $groupId > 0 ? $groupId : null;

        $rule = Database::fetch(
            "SELECT id, name, rate, tax_included, discount_cap
               FROM price_rules
              WHERE is_active = 1 AND item_id = ?
                AND (variant_id IS NULL OR variant_id = ?)
                AND channel IN (?, 'all')
                AND (school_id IS NULL OR school_id <=> ?)
                AND (school_group_id IS NULL OR school_group_id <=> ?)
                AND (party_id IS NULL OR party_id <=> ?)
                AND min_qty <= ?
                AND valid_from <= ? AND (valid_to IS NULL OR valid_to >= ?)
              ORDER BY priority ASC,
                       (party_id IS NOT NULL) DESC, (school_id IS NOT NULL) DESC,
                       (school_group_id IS NOT NULL) DESC,
                       (variant_id IS NOT NULL) DESC, (channel <> 'all') DESC,
                       min_qty DESC, valid_from DESC, id DESC
              LIMIT 1",
            [(int)$v['item_id'], $variantId, $channel, $schoolId, $groupId, $partyId, $qty, $date, $date]
        );
        if ($rule) {
            return [
                'rate' => (float)$rule['rate'], 'rule_id' => (int)$rule['id'], 'rule_name' => $rule['name'],
                'tax_included' => (bool)$rule['tax_included'],
                'discount_cap' => $rule['discount_cap'] !== null ? (float)$rule['discount_cap'] : null,
                'tax_rate' => self::slab($taxRate, $v['item_type'], (float)$rule['rate'], 1, (bool)$rule['tax_included']), 'item_tax_rate' => $taxRate, 'item_type' => $v['item_type'], 'source' => 'rule',
            ];
        }
        if ($v['base_rate'] !== null && (float)$v['base_rate'] > 0) {
            return ['rate' => (float)$v['base_rate'], 'rule_id' => null, 'rule_name' => null, 'tax_included' => true,
                    'discount_cap' => null, 'tax_rate' => self::slab($taxRate, $v['item_type'], (float)$v['base_rate'], 1, true), 'item_tax_rate' => $taxRate, 'item_type' => $v['item_type'], 'source' => 'base_rate'];
        }
        return null;
    }

    /** @return array{0:float, 1:float} a garment above this price (before GST, one piece) takes this GST % (Settings; 0 = one rate for all) */
    public static function garmentSlab(): array
    {
        return [Settings::num('garment_gst_limit', 2500), Settings::num('garment_gst_above', 18)];
    }

    /** The GST % of a line: garments above the limit take the higher rate. $net = after the line's discount, for $qty pieces. */
    public static function slab(float $itemRate, ?string $itemType, float $net, float $qty, bool $included): float
    {
        [$limit, $above] = self::garmentSlab();
        if ($itemType !== 'garment' || $limit <= 0 || $itemRate <= 0 || $itemRate >= $above || $qty <= 0) return $itemRate;
        $each = $net / $qty;
        if ($included) $each = $each * 100 / (100 + $itemRate);
        return round($each, 2) > $limit + 0.004 ? $above : $itemRate;
    }

    /**
     * How many pieces a quantity price looks at, per line: all sizes of the item together (Settings), unless the item has
     * a size-specific price list. The counter follows the same rule (pool_sizes in its item list).
     * @param array<int|string, array{variant_id:int, qty:float}> $lines @return array<int|string, float>
     */
    public static function quantities(array $lines): array
    {
        $out = array_map(fn($l) => (float)$l['qty'], $lines);
        if (!$lines || !self::poolSizes()) return $out;
        $vids = array_values(array_unique(array_map(fn($l) => (int)$l['variant_id'], $lines)));
        $item = array_column(Database::fetchAll('SELECT id, item_id FROM item_variants WHERE id IN (' . Database::placeholders($vids) . ')', $vids), 'item_id', 'id');
        $own = self::sizePriced(array_values(array_unique($item)));
        $sum = [];
        foreach ($lines as $l) { $i = $item[(int)$l['variant_id']] ?? 0; $sum[$i] = ($sum[$i] ?? 0.0) + (float)$l['qty']; }
        foreach ($lines as $k => $l) { $i = $item[(int)$l['variant_id']] ?? 0; if ($i && !isset($own[$i])) $out[$k] = round($sum[$i], 3); }
        return $out;
    }

    public static function poolSizes(): bool
    {
        return Settings::get('quantity_price_all_sizes', '1') === '1';
    }

    /** Items with a size-specific price list. @return array<int,int> keyed by item id */
    public static function sizePriced(?array $items = null): array
    {
        if ($items === []) return [];
        // A default rate entered when adding a size should preserve the existing quantity breaks for the item.
        return array_flip(array_map('intval', Database::fetchColumn('SELECT DISTINCT item_id FROM price_rules WHERE is_active = 1 AND variant_id IS NOT NULL AND NOT (' . self::ITEM_SIZE_RATE . ')'
            . ($items !== null ? ' AND item_id IN (' . Database::placeholders($items) . ')' : ''), $items ?? [])));
    }

    /** resolve() or a 422 naming the item — used where a sale must have a price. */
    public static function require(int $variantId, string $channel, ?int $schoolId = null, ?int $partyId = null, float $qty = 1): array
    {
        $p = self::resolve($variantId, $channel, $schoolId, $partyId, $qty);
        if (!$p) {
            $label = Stock::variant($variantId)['label'];
            throw AppException::businessRule("$label has no current price for this channel. Add a price rule (Sales → Price Rules).");
        }
        return $p;
    }

    /**
     * Line maths shared by POS and sales orders. Rates are GST-inclusive when the
     * rule says so; tax is then backed out of the amount, never added on top.
     * @return array{gross:float, discount:float, taxable:float, tax:float, total:float}
     */
    public static function line(float $qty, float $rate, float $discount, float $taxRate, bool $taxIncluded): array
    {
        $gross = round($qty * $rate, 2);
        $net = round($gross - $discount, 2);
        if ($taxIncluded) {
            $taxable = $taxRate > 0 ? round($net * 100 / (100 + $taxRate), 2) : $net;
            $tax = round($net - $taxable, 2);
            $total = $net;
        } else {
            $taxable = $net;
            $tax = round($net * $taxRate / 100, 2);
            $total = round($net + $tax, 2);
        }
        return ['gross' => $gross, 'discount' => round($discount, 2), 'taxable' => $taxable, 'tax' => $tax, 'total' => $total];
    }

    /**
     * Share an amount off the whole bill (an order-level discount, GST included) over priced lines by their
     * value, and work each line's taxable value and GST out again from what is left: a discount shown on the
     * invoice lowers the taxable value (CGST Act s.15(3)(a)), so the tax falls with it. Each line needs
     * 'total' and 'tax_rate'; it comes back with 'order_discount' and new 'taxable', 'tax' and 'total'.
     * The last line takes the paise so the shares add up to the discount exactly. One rule for the invoice,
     * its print and the GST returns.
     */
    public static function shareDiscount(array $lines, float $discount): array
    {
        $sum = round(array_sum(array_map(fn($l) => (float)$l['total'], $lines)), 2);
        $discount = round(min(max($discount, 0.0), $sum), 2);
        if (!$lines || $discount < 0.01 || $sum <= 0) {
            foreach ($lines as &$l) $l['order_discount'] = 0.0;
            unset($l);
            return $lines;
        }
        $left = $discount;
        $last = count($lines) - 1;
        foreach (array_keys($lines) as $n => $i) {
            $l = &$lines[$i];
            $share = $n === $last ? $left : min(round($discount * (float)$l['total'] / $sum, 2), $left);
            $net = round((float)$l['total'] - $share, 2);
            $rate = (float)$l['tax_rate'];
            $taxable = $rate > 0 ? round($net * 100 / (100 + $rate), 2) : $net;
            $l['order_discount'] = $share;
            $l['taxable'] = $taxable;
            $l['tax'] = round($net - $taxable, 2);
            $l['total'] = $net;
            $left = round($left - $share, 2);
            unset($l);
        }
        return $lines;
    }
}
