<?php
declare(strict_types=1);

/**
 * What a return or a size swap is worth on a bill sold with offers or sets.
 *
 * Whatever comes back, and in whatever order, the parent has paid in the end exactly what the pieces kept cost:
 *   refund now = share paid for the pieces coming back - (offer money lost by what is kept - what earlier returns already held back)
 * The bracket is negative when an earlier return held back more than is still due, and that is then given back.
 *
 * A swap for another size of the same garment breaks nothing: the new piece takes the old one's place in the offer or set
 * (pos_swap_links), and the parent pays only the difference between the two sizes' own prices.
 */
final class PosSwaps
{
    /** Pieces of a bill line that stand in for a line of an earlier bill. */
    public static function active(int $newLineId): array
    {
        return Database::fetchAll('SELECT k.*, l.bill_id AS root_bill_id, l.qty AS root_qty FROM pos_swap_links k JOIN pos_bill_lines l ON l.id = k.root_line_id
            WHERE k.new_line_id = ? AND k.qty > k.returned_qty ORDER BY k.id', [$newLineId]);
    }

    /** Offer money the pieces of a bill lose when $returning (line id => qty) comes back, counting swapped sizes as kept. */
    private static function lost(int $billId, array $returning): float
    {
        $lines = Database::fetchAll('SELECT pl.id, pl.variant_id, v.item_id, i.category, pl.qty, pl.rate, pl.promotion_id, pl.promo_discount,
                pl.returned_qty - COALESCE((SELECT SUM(k.qty - k.returned_qty) FROM pos_swap_links k WHERE k.root_line_id = pl.id), 0) AS returned_qty
            FROM pos_bill_lines pl JOIN item_variants v ON v.id = pl.variant_id JOIN items i ON i.id = v.item_id WHERE pl.bill_id = ?', [$billId]);
        return array_filter($lines, fn($l) => $l['promotion_id'] !== null) ? Promotions::clawback($lines, $returning) : 0.0;
    }

    private static function heldBefore(int $billId): float
    {
        return round((float)Database::value('SELECT COALESCE(SUM(amount), 0) FROM pos_offer_claws WHERE bill_id = ?', [$billId])
            + (float)Database::value("SELECT COALESCE(SUM(r.offer_clawback), 0) FROM sales_returns r WHERE r.source_type = 'pos_bill' AND r.source_id = ? AND (r.notes IS NULL OR r.notes NOT LIKE 'Undone:%')
                AND NOT EXISTS (SELECT 1 FROM pos_offer_claws c WHERE c.return_id = r.id)", [$billId]), 2);
    }

    private static function priceNow(int $variantId, array $bill): ?float
    {
        $type = (string)Database::value('SELECT type FROM locations WHERE id = ?', [(int)$bill['location_id']]);
        $p = Pricing::resolve($variantId, Pricing::channelFor($type), $bill['school_id'] !== null ? (int)$bill['school_id'] : null);
        return $p ? (float)$p['rate'] : null;
    }

    /**
     * @param array $back  [[line => pos_bill_lines row, qty, total => share paid for the pieces]]
     * @param array $new   lines of the new bill [[variant_id, qty, total, bundle_ref?]]; their keys come back in 'links'
     * @return array{value: float, clawback: float, swapped: float, links: array, link_returns: array<int,float>, claws: array<int,float>}
     */
    public static function quote(array $bill, array $back, array $new): array
    {
        $free = [];
        foreach ($new as $k => $n) {
            if (!empty($n['bundle_ref']) || (float)$n['qty'] <= 0) continue;
            $v = Stock::variant((int)$n['variant_id']);
            if ($v['uom'] === 'm') continue;
            $free[$k] = ['same' => self::garment((int)$n['variant_id']), 'variant' => (int)$n['variant_id'], 'qty' => (float)$n['qty'], 'unit' => (float)$n['total'] / (float)$n['qty']];
        }
        $value = $shares = $swapped = 0.0;
        $links = $linkReturns = $returning = [];
        foreach ($back as $b) {
            $line = $b['line'];
            $left = (float)$b['qty'];
            $unit = (float)$b['total'] / $left;
            $shares += (float)$b['total'];
            $chain = self::active((int)$line['id']);
            // Which first-bought line the next $q pieces stand for: swapped ones first.
            $roots = function (float $q) use (&$chain, $line, &$linkReturns): array {
                $out = [];
                foreach ($chain as &$k) {
                    $take = min($q, round((float)$k['qty'] - (float)$k['returned_qty'], 3));
                    if ($take <= 0) continue;
                    $k['returned_qty'] = (float)$k['returned_qty'] + $take;
                    $linkReturns[(int)$k['id']] = ($linkReturns[(int)$k['id']] ?? 0.0) + $take;
                    $out[] = ['line' => (int)$k['root_line_id'], 'bill' => (int)$k['root_bill_id'], 'qty' => $take, 'link' => $k];
                    $q = round($q - $take, 3);
                }
                unset($k);
                if ($q > 0.0005) $out[] = ['line' => (int)$line['id'], 'bill' => (int)$line['bill_id'], 'qty' => $q, 'link' => null];
                return $out;
            };
            $same = self::garment((int)$line['variant_id']);
            foreach ($free as $k => &$n) {
                $q = min($left, $n['qty']);
                if ($q <= 0.0005 || $n['same'] !== $same) continue;
                $old = self::priceNow((int)$line['variant_id'], $bill);
                $fresh = self::priceNow($n['variant'], $bill);
                $credit = round(max(0.0, $n['unit'] - ($old !== null && $fresh !== null ? $fresh - $old : 0.0)), 2);
                foreach ($roots($q) as $r) $links[] = ['key' => $k, 'root_line_id' => $r['line'], 'qty' => $r['qty'], 'allowance' => $credit];
                $value += $credit * $q;
                $swapped += $q;
                $n['qty'] = round($n['qty'] - $q, 3);
                $left = round($left - $q, 3);
            }
            unset($n);
            if ($left <= 0.0005) continue;
            foreach ($roots($left) as $r) {
                $value += $unit * $r['qty'];
                if ($r['link']) {
                    $root = Database::fetch('SELECT * FROM pos_bill_lines WHERE id = ?', [$r['line']]);
                    $paid = json_decode((string)$root['money_snapshot'], true)['total'] ?? $root['line_total'];
                    $value += ((float)$paid / (float)$root['qty'] - (float)$r['link']['allowance']) * $r['qty'];
                }
                $returning[$r['bill']][$r['line']] = ($returning[$r['bill']][$r['line']] ?? 0.0) + $r['qty'];
            }
        }
        $claws = [];
        foreach ($returning as $billId => $lines) {
            $claw = round(min(self::lost($billId, $lines) - self::heldBefore($billId), max(0.0, $value)), 2);
            $claws[$billId] = $claw;
            $value -= $claw;
        }
        $claws += [(int)$bill['id'] => 0.0];   // recorded even when nothing is held back, so a swap's credit is never read as a hold
        $value = round(max(0.0, $value), 2);
        return ['value' => $value, 'clawback' => round($shares - $value, 2), 'swapped' => $swapped, 'links' => $links, 'link_returns' => $linkReturns, 'claws' => $claws];
    }

    /** Keep what the quote decided. $newLineIds: key of the new bill's line => pos_bill_lines.id. */
    public static function record(int $returnId, array $quote, array $newLineIds = []): void
    {
        $lines = Database::fetchAll('SELECT id, qty * rate AS value FROM sales_return_lines WHERE return_id = ? ORDER BY id', [$returnId]);
        $all = array_sum(array_column($lines, 'value'));
        $left = $quote['clawback'];
        foreach ($lines as $i => $l) {
            $part = $i === count($lines) - 1 ? $left : round($quote['clawback'] * ($all > 0 ? (float)$l['value'] / $all : 0), 2);
            $left = round($left - $part, 2);
            if ($part != 0.0) Database::execute('UPDATE sales_return_lines SET claw = ? WHERE id = ?', [$part, (int)$l['id']]);
        }
        foreach ($quote['claws'] as $billId => $amount) Database::insert('pos_offer_claws', ['return_id' => $returnId, 'bill_id' => $billId, 'amount' => $amount]);
        foreach ($quote['link_returns'] as $linkId => $qty) {
            Database::execute('UPDATE pos_swap_links SET returned_qty = returned_qty + ? WHERE id = ?', [$qty, $linkId]);
            Database::insert('pos_swap_returns', ['return_id' => $returnId, 'link_id' => $linkId, 'qty' => $qty]);
        }
        foreach ($quote['links'] as $l) {
            Database::insert('pos_swap_links', ['return_id' => $returnId, 'new_line_id' => $newLineIds[$l['key']], 'root_line_id' => $l['root_line_id'], 'qty' => $l['qty'], 'allowance' => $l['allowance']]);
        }
    }

    /** The exchange was undone (its bill was voided). */
    public static function undo(int $returnId): void
    {
        foreach (Database::fetchAll('SELECT link_id, qty FROM pos_swap_returns WHERE return_id = ?', [$returnId]) as $r) {
            Database::execute('UPDATE pos_swap_links SET returned_qty = GREATEST(0, returned_qty - ?) WHERE id = ?', [(float)$r['qty'], (int)$r['link_id']]);
        }
        foreach (['pos_swap_returns', 'pos_swap_links', 'pos_offer_claws'] as $t) Database::execute("DELETE FROM `$t` WHERE return_id = ?", [$returnId]);
    }

    /** The same garment in any size: item, tier and colour. */
    public static function garment(int $variantId): string
    {
        $v = Database::fetch('SELECT item_id, tier, colour FROM item_variants WHERE id = ?', [$variantId]);
        return $v ? $v['item_id'] . '|' . $v['tier'] . '|' . $v['colour'] : "?$variantId";
    }
}
