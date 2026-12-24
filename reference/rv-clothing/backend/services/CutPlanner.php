<?php
declare(strict_types=1);

/**
 * The cutting calculator (meeting 2): "before we cut, show how many sets a roll gives and how
 * much is wasted, so we cut accordingly".
 *
 * Pure arithmetic — no database. Every length is worked in whole centimetres so 1.20 m × 3 is
 * exactly 3.60 m and the optimiser is exact. Three questions:
 *
 *   forRoll()        one roll (or a length) → for each size: how many 1-set / 2-set / 3-set pieces
 *                    it gives and what is left ("single category"), and the size MIX that leaves
 *                    the least ("mixed category"), optionally capped by how many of each size are
 *                    wanted.
 *   forRequirement() a size mix wanted (e.g. 100 shirts: 36×30, 38×40, 40×30) → metres needed and
 *                    which rolls to cut them from so the fewest metres are left in short ends
 *                    (best-fit decreasing), and what is short.
 *   leftover()       what is left on a roll: a usable remnant (≥ the shortest usable length,
 *                    Settings min_usable_remnant_m) goes back to stock on the roll; shorter is scrap.
 *
 * Each roll loses `end_loss` at its ends (Settings roll_end_loss_m) before any piece is cut.
 */
final class CutPlanner
{
    /** Pieces of n sets per cut (a 2-set piece is one length for two uniforms). */
    public const PACKS = [1, 2, 3];
    /** The optimiser works on lengths up to this many centimetres (1,000 m). */
    private const MAX_CM = 100000;

    /** Metres → whole centimetres. */
    public static function cm(float $m): int
    {
        return (int)round($m * 100);
    }

    public static function m(int $cm): float
    {
        return round($cm / 100, 2);
    }

    /**
     * What is left on a roll after cutting: usable remnant or scrap.
     * @return array{metres: float, usable: bool}
     */
    public static function leftover(float $metres, float $minUsable): array
    {
        $metres = max(0.0, round($metres, 3));
        return ['metres' => $metres, 'usable' => $metres > 0 && $metres + 1e-9 >= $minUsable];
    }

    /**
     * @param float $length   metres on the roll
     * @param array $sizes    [['key' => string|int, 'label' => string, 'metres' => float, 'cap' => ?int], …] metres per set of that size
     * @param array $opts     ['end_loss' => float, 'min_usable' => float, 'packs' => int[]]
     * @return array{length: float, usable_length: float, single: array, mixed: array}
     */
    public static function forRoll(float $length, array $sizes, array $opts = []): array
    {
        $endLoss = (float)($opts['end_loss'] ?? 0.1);
        $minUsable = (float)($opts['min_usable'] ?? 0.5);
        $packs = $opts['packs'] ?? self::PACKS;
        $usableCm = max(0, min(self::MAX_CM, self::cm($length) - self::cm($endLoss)));
        $sizes = array_values(array_filter($sizes, fn($s) => (float)$s['metres'] > 0));

        // Single category: one size (and one pack size) from the whole roll.
        $single = [];
        foreach ($sizes as $s) {
            $per = self::cm((float)$s['metres']);
            $row = ['key' => $s['key'], 'label' => $s['label'], 'metres_per_set' => self::m($per), 'packs' => []];
            foreach ($packs as $p) {
                $piece = $per * $p;
                $n = $piece > 0 ? intdiv($usableCm, $piece) : 0;
                $leftCm = $usableCm - $n * $piece;
                $left = self::leftover(self::m($leftCm), $minUsable);
                $row['packs'][] = [
                    'pack_sets' => $p, 'pieces' => $n, 'sets' => $n * $p, 'metres_used' => self::m($n * $piece),
                    'left' => $left['metres'], 'left_usable' => $left['usable'],
                    'wastage' => $left['usable'] ? 0.0 : $left['metres'],
                    'wastage_pct' => $usableCm > 0 ? round(($left['usable'] ? 0 : $leftCm) / ($usableCm + self::cm($endLoss)) * 100, 1) : 0.0,
                ];
            }
            $single[] = $row;
        }

        return [
            'length'        => round($length, 3),
            'end_loss'      => $endLoss,
            'usable_length' => self::m($usableCm),
            'min_usable'    => $minUsable,
            'single'        => $single,
            'mixed'         => self::bestMix($usableCm, $sizes, $minUsable, self::cm($endLoss)),
            'balanced'      => self::balancedMix($usableCm, $sizes, $minUsable, self::cm($endLoss)),
        ];
    }

    /**
     * Mixed sizes in proportion (weight per size, default 1 each — "S, M, L together"): as many
     * whole rounds of the proportion as fit, then the rest of the roll filled with the least-waste
     * mix. What a stall or a school order actually wants from one roll.
     */
    public static function balancedMix(int $usableCm, array $sizes, float $minUsable, int $endLossCm = 0): array
    {
        $round = 0;
        foreach ($sizes as $s) $round += self::cm((float)$s['metres']) * max(0, (int)($s['weight'] ?? 1));
        $rounds = $round > 0 ? intdiv($usableCm, $round) : 0;
        $base = [];
        foreach ($sizes as $i => $s) {
            $n = $rounds * max(0, (int)($s['weight'] ?? 1));
            if (isset($s['cap']) && $s['cap'] !== null) $n = min($n, (int)$s['cap']);
            $base[$i] = $n;
        }
        $usedCm = 0;
        foreach ($sizes as $i => $s) $usedCm += $base[$i] * self::cm((float)$s['metres']);
        $rest = $sizes;
        foreach ($rest as $i => &$s) if (isset($s['cap']) && $s['cap'] !== null) $s['cap'] = max(0, (int)$s['cap'] - $base[$i]);
        unset($s);
        $fill = self::bestMix($usableCm - $usedCm, $rest, $minUsable, 0);
        $extra = [];
        foreach ($fill['lines'] as $l) $extra[(string)$l['key']] = $l['sets'];
        $lines = [];
        $sets = 0;
        foreach ($sizes as $i => $s) {
            $n = $base[$i] + ($extra[(string)$s['key']] ?? 0);
            if ($n <= 0) continue;
            $sets += $n;
            $lines[] = ['key' => $s['key'], 'label' => $s['label'], 'sets' => $n, 'metres_per_set' => round((float)$s['metres'], 3), 'metres' => self::m($n * self::cm((float)$s['metres']))];
        }
        $leftCm = self::cm($fill['left']);
        $left = self::leftover($fill['left'], $minUsable);
        $total = $usableCm + $endLossCm;
        return [
            'lines' => $lines, 'sets' => $sets, 'rounds' => $rounds, 'metres_used' => self::m($usableCm - $leftCm),
            'left' => $left['metres'], 'left_usable' => $left['usable'], 'wastage' => $left['usable'] ? 0.0 : $left['metres'],
            'wastage_pct' => $total > 0 ? round(($left['usable'] ? 0 : $leftCm) / $total * 100, 1) : 0.0,
        ];
    }

    /**
     * Mixed category: the counts per size (each ≤ its cap, when given) that use the most of the
     * roll; among equal use, the one with more pieces. Bounded knapsack on centimetres with the
     * counts split into powers of two, so a 100 m roll with ten sizes is a few hundred thousand steps.
     */
    public static function bestMix(int $usableCm, array $sizes, float $minUsable, int $endLossCm = 0): array
    {
        $items = []; // [size index, count, length cm]
        foreach ($sizes as $i => $s) {
            $per = self::cm((float)$s['metres']);
            if ($per <= 0) continue;
            $max = intdiv($usableCm, $per);
            if (isset($s['cap']) && $s['cap'] !== null) $max = min($max, max(0, (int)$s['cap']));
            for ($k = 1; $max > 0; $k *= 2) {
                $take = min($k, $max);
                $items[] = [$i, $take, $take * $per];
                $max -= $take;
            }
        }
        // best[c] = most pieces that exactly fill c cm (−1 = not reachable). took[idx] marks, one byte
        // per length, where item idx improved best[] — walking the items backwards rebuilds the mix
        // without ever using one item twice (a single "came from" array can, and break the caps).
        $best = array_fill(0, $usableCm + 1, -1);
        $best[0] = 0;
        $took = [];
        foreach ($items as $idx => [$si, $count, $len]) {
            $mark = str_repeat("\0", $usableCm + 1);
            for ($c = $usableCm; $c >= $len; $c--) {
                $prev = $best[$c - $len];
                if ($prev < 0) continue;
                if ($prev + $count > $best[$c]) {
                    $best[$c] = $prev + $count;
                    $mark[$c] = "\1";
                }
            }
            $took[$idx] = $mark;
        }
        $fill = $usableCm;
        while ($fill > 0 && $best[$fill] < 0) $fill--;
        $counts = array_fill(0, count($sizes), 0);
        $c = $fill;
        for ($idx = count($items) - 1; $idx >= 0 && $c > 0; $idx--) {
            if ($took[$idx][$c] !== "\1") continue;
            $counts[$items[$idx][0]] += $items[$idx][1];
            $c -= $items[$idx][2];
        }
        $mix = [];
        foreach ($sizes as $i => $s) {
            if ($counts[$i] > 0) $mix[] = ['key' => $s['key'], 'label' => $s['label'], 'sets' => $counts[$i], 'metres_per_set' => round((float)$s['metres'], 3), 'metres' => self::m($counts[$i] * self::cm((float)$s['metres']))];
        }
        $leftCm = $usableCm - $fill;
        $left = self::leftover(self::m($leftCm), $minUsable);
        $total = $usableCm + $endLossCm;
        return [
            'lines' => $mix, 'sets' => array_sum($counts), 'metres_used' => self::m($fill),
            'left' => $left['metres'], 'left_usable' => $left['usable'], 'wastage' => $left['usable'] ? 0.0 : $left['metres'],
            'wastage_pct' => $total > 0 ? round(($left['usable'] ? 0 : $leftCm) / $total * 100, 1) : 0.0,
        ];
    }

    /**
     * A size mix wanted → metres needed and a roll-by-roll cutting plan.
     *
     * @param array $lines [['key' => …, 'label' => 'M', 'qty' => int, 'metres' => float], …] metres per piece
     * @param array $rolls [['roll_id' => ?int, 'lot_no' => string, 'label' => string, 'metres' => float], …] available rolls
     * @param array $opts  ['end_loss' => float, 'min_usable' => float]
     */
    public static function forRequirement(array $lines, array $rolls, array $opts = []): array
    {
        $endLossCm = self::cm((float)($opts['end_loss'] ?? 0.1));
        $minUsable = (float)($opts['min_usable'] ?? 0.5);
        $need = 0;
        $pieces = [];
        foreach ($lines as $i => $l) {
            $per = self::cm((float)$l['metres']);
            $qty = max(0, (int)$l['qty']);
            if ($per <= 0 || $qty === 0) continue;
            $need += $per * $qty;
            for ($k = 0; $k < $qty; $k++) $pieces[] = [$i, $per];
        }
        // Best-fit decreasing: the longest piece first, into the roll it fits most tightly.
        usort($pieces, fn($a, $b) => $b[1] <=> $a[1]);
        $bins = [];
        foreach ($rolls as $r) {
            $cap = max(0, self::cm((float)$r['metres']) - $endLossCm);
            $bins[] = ['roll' => $r, 'free' => $cap, 'cap' => $cap, 'cut' => []];
        }
        $short = array_fill_keys(array_keys($lines), 0);
        foreach ($pieces as [$li, $per]) {
            $pick = -1;
            foreach ($bins as $b => $bin) {
                if ($bin['free'] >= $per && ($pick < 0 || $bin['free'] < $bins[$pick]['free'])) $pick = $b;
            }
            if ($pick < 0) { $short[$li]++; continue; }
            $bins[$pick]['free'] -= $per;
            $bins[$pick]['cut'][$li] = ($bins[$pick]['cut'][$li] ?? 0) + 1;
        }
        $plan = [];
        $usedRolls = 0;
        $wastage = 0;
        $remnant = 0;
        foreach ($bins as $bin) {
            if (!$bin['cut']) continue;
            $usedRolls++;
            $left = self::leftover(self::m($bin['free']), $minUsable);
            if ($left['usable']) $remnant += $bin['free']; else $wastage += $bin['free'];
            $cut = [];
            foreach ($bin['cut'] as $li => $n) {
                $cut[] = ['key' => $lines[$li]['key'], 'label' => $lines[$li]['label'], 'pieces' => $n, 'metres' => self::m($n * self::cm((float)$lines[$li]['metres']))];
            }
            $plan[] = [
                'roll_id' => $bin['roll']['roll_id'] ?? null, 'lot_no' => $bin['roll']['lot_no'] ?? '', 'label' => $bin['roll']['label'] ?? '',
                'metres' => round((float)$bin['roll']['metres'], 3), 'cut' => $cut, 'metres_used' => self::m($bin['cap'] - $bin['free']),
                'left' => $left['metres'], 'left_usable' => $left['usable'],
            ];
        }
        $shortLines = [];
        $shortCm = 0;
        foreach ($short as $li => $n) {
            if ($n <= 0) continue;
            $per = self::cm((float)$lines[$li]['metres']);
            $shortCm += $n * $per;
            $shortLines[] = ['key' => $lines[$li]['key'], 'label' => $lines[$li]['label'], 'pieces' => $n, 'metres' => self::m($n * $per)];
        }
        $available = array_sum(array_map(fn($r) => self::cm((float)$r['metres']), $rolls));
        return [
            'metres_needed'    => self::m($need),
            'metres_available' => self::m($available),
            'rolls_used'       => $usedRolls,
            'plan'             => $plan,
            'short'            => $shortLines,
            'metres_short'     => self::m($shortCm),
            'remnant'          => self::m($remnant),
            'wastage'          => self::m($wastage + $usedRolls * $endLossCm),
        ];
    }
}
