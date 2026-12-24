<?php
declare(strict_types=1);

/**
 * Class labels for student strength and pattern class groups: "Class 3", "III", "std 3" and "3" are one class;
 * "LKG-UKG, 1-3" is LKG, UKG, 1, 2, 3. Known classes sort in school order (Pre-KG … 12); anything else is kept
 * as typed (upper case) and sorts after them.
 */
final class ClassLabels
{
    public const ORDER = ['PREKG', 'NURSERY', 'LKG', 'UKG', '1', '2', '3', '4', '5', '6', '7', '8', '9', '10', '11', '12'];
    private const ROMAN = ['I' => '1', 'II' => '2', 'III' => '3', 'IV' => '4', 'V' => '5', 'VI' => '6', 'VII' => '7', 'VIII' => '8', 'IX' => '9', 'X' => '10', 'XI' => '11', 'XII' => '12'];
    private const ALIASES = ['PRE-KG' => 'PREKG', 'PRE KG' => 'PREKG', 'PREKG' => 'PREKG', 'PKG' => 'PREKG', 'PLAYSCHOOL' => 'PREKG', 'PLAY SCHOOL' => 'PREKG',
        'NURSERY' => 'NURSERY', 'NUR' => 'NURSERY', 'LKG' => 'LKG', 'L.K.G' => 'LKG', 'L.K.G.' => 'LKG', 'UKG' => 'UKG', 'U.K.G' => 'UKG', 'U.K.G.' => 'UKG'];

    /** One class label in its stored form ("Class III" → "3", "pre kg" → "PREKG"); '' for a blank. */
    public static function normalise(string $label): string
    {
        $s = strtoupper(trim(preg_replace('/\s+/', ' ', $label)));
        $s = trim((string)preg_replace('/^(CLASS|STD\.?|STANDARD|GRADE|GR\.?)\s*/', '', $s));
        if ($s === '') return '';
        if (isset(self::ALIASES[$s])) return self::ALIASES[$s];
        if (isset(self::ROMAN[$s])) return self::ROMAN[$s];
        if (preg_match('/^0*(\d{1,2})(ST|ND|RD|TH)?$/', $s, $m)) return (string)(int)$m[1];
        return mb_substr($s, 0, 20);
    }

    /** "LKG-UKG, 1 to 3, 5" → ['LKG', 'UKG', '1', '2', '3', '5'] (school order, no repeats). */
    public static function expand(string $text): array
    {
        $out = [];
        foreach (preg_split('/[,;\/]+/', $text) ?: [] as $part) {
            $part = trim($part);
            if ($part === '') continue;
            $whole = self::normalise($part);
            if (in_array($whole, self::ORDER, true)) { $out[$whole] = true; continue; }
            if (preg_match('/^(.+?)\s*(?:-|–|—|\bTO\b)\s*(.+)$/i', $part, $m)) {
                $a = array_search(self::normalise($m[1]), self::ORDER, true);
                $b = array_search(self::normalise($m[2]), self::ORDER, true);
                if ($a !== false && $b !== false) {
                    foreach (array_slice(self::ORDER, min($a, $b), abs($b - $a) + 1) as $c) $out[$c] = true;
                    continue;
                }
            }
            $out[$whole] = true;
        }
        return self::sort(array_map('strval', array_keys($out)));
    }

    /** @param string[] $labels */
    public static function sort(array $labels): array
    {
        $labels = array_map('strval', $labels);
        usort($labels, fn($x, $y) => [self::rank($x), $x] <=> [self::rank($y), $y]);
        return array_values($labels);
    }

    public static function rank(string $label): int
    {
        $i = array_search($label, self::ORDER, true);
        return $i === false ? 100 : (int)$i;
    }

    /** ['LKG', 'UKG', '1', '2', '3', '5'] → "LKG–3, 5": runs of known classes joined with a dash. */
    public static function text(array $labels): string
    {
        $labels = self::sort($labels);
        $parts = [];
        $run = [];
        $flush = function () use (&$run, &$parts) {
            if (!$run) return;
            $parts[] = count($run) > 2 ? self::show($run[0]) . '–' . self::show(end($run)) : implode(', ', array_map([self::class, 'show'], $run));
            $run = [];
        };
        $prev = null;
        foreach ($labels as $l) {
            $r = self::rank($l);
            if ($r < 100 && $prev !== null && $r === $prev + 1) { $run[] = $l; $prev = $r; continue; }
            $flush();
            if ($r < 100) { $run = [$l]; $prev = $r; } else { $parts[] = self::show($l); $prev = null; }
        }
        $flush();
        return implode(', ', $parts);
    }

    public static function show(string $label): string
    {
        return ['PREKG' => 'Pre-KG', 'NURSERY' => 'Nursery'][$label] ?? $label;
    }

    /**
     * A class as a student's record holds it ("6 B", "Class VI - A", "LKG") → [class, section]: ['6', 'B'],
     * ['6', 'A'], ['LKG', null]. A label that is not a known class is returned whole, with no section.
     */
    public static function split(?string $text): array
    {
        $t = trim((string)$text);
        if ($t === '') return ['', null];
        $whole = self::normalise($t);
        if (in_array($whole, self::ORDER, true)) return [$whole, null];
        if (preg_match('/^(.+?)[\s\-\/]+([A-Za-z])$/', $t, $m)) {
            $c = self::normalise($m[1]);
            if (in_array($c, self::ORDER, true)) return [$c, strtoupper($m[2])];
        }
        return [$whole, null];
    }

    /**
     * The class a student moves up to next season, resolved from the school's class sequence when provided.
     * Pre-KG → Nursery → LKG → UKG → 1 → … → 12; when $sequence names PREKG without NURSERY, PREKG moves to LKG.
     * Null after 12 (passes out) and for a label that is not a known class (the person confirms it by hand).
     * @param ?string[] $sequence Optional list of class labels in use at the school/grid.
     */
    public static function next(?string $text, ?array $sequence = null): ?string
    {
        [$class, $section] = self::split($text);
        if ($class === '') return null;
        $ladder = self::ORDER;
        if ($sequence !== null && $sequence !== []) {
            $norm = array_values(array_unique(array_filter(array_map(fn($c) => self::split((string)$c)[0], $sequence), fn($c) => $c !== '')));
            if (in_array('PREKG', $norm, true) && !in_array('NURSERY', $norm, true)) {
                $ladder = array_values(array_filter($ladder, fn($c) => $c !== 'NURSERY'));
            }
        }
        $i = array_search($class, $ladder, true);
        if ($i === false || $i === count($ladder) - 1) return null;
        $next = $ladder[$i + 1];
        return $section ? "$next $section" : $next;
    }

    /** Whether a class label is the last class (12): the student passes out instead of moving up. */
    public static function isLast(?string $text): bool
    {
        return self::split($text)[0] === self::ORDER[count(self::ORDER) - 1];
    }

    /**
     * The pattern a person wears for a garment: the school's (or any school's) active pattern of the item whose
     * class group names the class and the boy / girl. Null when there is none or it cannot be told.
     */
    public static function patternFor(?int $schoolId, int $itemId, ?string $class, ?string $gender): ?int
    {
        [$c] = self::split($class);
        if ($c === '') {
            // No class: the item's only pattern for the school, if it has just one.
            $ids = Database::fetchColumn('SELECT id FROM patterns WHERE item_id = ? AND is_active = 1 AND (school_id <=> ? OR school_id IS NULL) ORDER BY school_id IS NULL, priority, id', [$itemId, $schoolId]);
            return count($ids) === 1 ? (int)$ids[0] : null;
        }
        $g = $gender === 'male' ? 'boys' : ($gender === 'female' ? 'girls' : null);
        $rows = Database::fetchAll(
            'SELECT p.id, p.school_id, pg.classes, pg.gender, i.wearer FROM patterns p JOIN items i ON i.id = p.item_id JOIN pattern_groups pg ON pg.pattern_id = p.id
              WHERE p.item_id = ? AND p.is_active = 1 AND (p.school_id <=> ? OR p.school_id IS NULL)
              ORDER BY p.school_id IS NULL, p.priority, p.id, pg.sort', [$itemId, $schoolId]);
        foreach ($rows as $r) {
            if (!in_array($c, array_map('strval', explode(',', (string)$r['classes'])), true)) continue;
            $eff = ProductionPlans::intersectGender((string)$r['gender'], $r['wearer'] ?? null)['effective'];
            if ($eff === null) continue;
            if ($eff !== 'both' && $g !== null && $eff !== $g) continue;
            return (int)$r['id'];
        }
        return null;
    }
}
