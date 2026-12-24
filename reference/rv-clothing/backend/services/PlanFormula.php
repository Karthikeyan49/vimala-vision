<?php
declare(strict_types=1);

/**
 * The business's planning formulas (Settings → Planning formulas), worked out by a small calculator written for
 * this: numbers, the variables below, + − × ÷, brackets and max / min / ceil / floor / round / abs. Nothing typed is
 * ever run as code (no eval): the text is split into tokens, parsed into a tree and the tree is evaluated.
 *
 *   PlanFormula::check($text)              → error message, or null when the formula is usable
 *   PlanFormula::evaluate($text, $vars)    → the number (a division by zero counts as 0)
 */
final class PlanFormula
{
    /** variable => what it holds (also the help shown beside the formula editor). */
    public const VARIABLES = [
        'students'        => 'Students in the class group (boys, girls or both, as the group says)',
        'sets'            => 'Sets per student of the garment',
        'share'           => "This size's share of the group's sales last season (0 to 1; an equal share when there is no history)",
        'last_year'       => 'Pieces of this size the group bought last season (this system + imported history)',
        'group_last_year' => "Pieces of all the group's sizes bought last season",
        'sizes'           => 'Number of sizes the group wears',
        'buffer_pct'      => 'Buffer %',
        'growth_pct'      => 'Growth %',
        'extra'           => 'Additional pieces for the size',
    ];
    /** function => [fewest, most] arguments. */
    private const FUNCTIONS = ['max' => [1, 20], 'min' => [1, 20], 'ceil' => [1, 1], 'floor' => [1, 1], 'round' => [1, 2], 'abs' => [1, 1]];
    private const MAX_LENGTH = 500;
    private const MAX_TOKENS = 300;
    private const MAX_DEPTH = 40;

    /** Sample values the editor's "Test" starts from, and that check() evaluates with. */
    public const SAMPLE = ['students' => 120, 'sets' => 2, 'share' => 0.25, 'last_year' => 50, 'group_last_year' => 200, 'sizes' => 5, 'buffer_pct' => 10, 'growth_pct' => 5, 'extra' => 0];

    /** @var array<int, array{0:string,1:mixed,2:int}> */
    private array $tokens = [];
    private int $pos = 0;
    private int $depth = 0;

    /** The problem with a formula, in words, or null when it parses and gives a number for the sample figures. */
    public static function check(string $text): ?string
    {
        try {
            $tree = self::parse($text);
            $v = self::run($tree, self::SAMPLE);
            if (!is_finite($v)) return 'The formula does not give a number for the sample figures.';
            return null;
        } catch (InvalidArgumentException $e) {
            return $e->getMessage();
        }
    }

    /** @param array<string, float|int> $vars @throws InvalidArgumentException when the formula is not valid */
    public static function evaluate(string $text, array $vars): float
    {
        return self::run(self::parse($text), $vars);
    }

    /** The variables a formula uses (for the plan page: "uses students, sets, share"). */
    public static function variablesIn(string $text): array
    {
        $out = [];
        foreach (self::tokenize($text) as [$type, $value]) if ($type === 'name' && isset(self::VARIABLES[$value])) $out[$value] = true;
        return array_keys($out);
    }

    // ── Parsing ───────────────────────────────────────────────────────────────

    private static function parse(string $text): array
    {
        $p = new self();
        $p->tokens = self::tokenize($text);
        if (!$p->tokens) throw new InvalidArgumentException('Write a formula.');
        $tree = $p->expression();
        if ($p->pos < count($p->tokens)) throw new InvalidArgumentException('Unexpected "' . $p->tokens[$p->pos][1] . '" at character ' . ($p->tokens[$p->pos][2] + 1) . '.');
        return $tree;
    }

    /** @return array<int, array{0:string,1:mixed,2:int}> [type, value, offset] — types num, name, op, lp, rp, comma */
    private static function tokenize(string $text): array
    {
        if (mb_strlen($text) > self::MAX_LENGTH) throw new InvalidArgumentException('A formula can be at most ' . self::MAX_LENGTH . ' characters.');
        $text = str_replace(['×', '÷', '−', '–'], ['*', '/', '-', '-'], strtolower($text));
        $out = [];
        $n = strlen($text);
        $i = 0;
        while ($i < $n) {
            $c = $text[$i];
            if (ctype_space($c)) { $i++; continue; }
            if (ctype_digit($c) || ($c === '.' && $i + 1 < $n && ctype_digit($text[$i + 1]))) {
                if (!preg_match('/\G(\d+(?:\.\d+)?|\.\d+)/', $text, $m, 0, $i)) throw new InvalidArgumentException('A number is not written right at character ' . ($i + 1) . '.');
                $out[] = ['num', (float)$m[1], $i];
                $i += strlen($m[1]);
            } elseif (ctype_alpha($c) || $c === '_') {
                preg_match('/\G[a-z_][a-z0-9_]*/', $text, $m, 0, $i);
                $out[] = ['name', $m[0], $i];
                $i += strlen($m[0]);
            } elseif (str_contains('+-*/', $c)) {
                $out[] = ['op', $c, $i];
                $i++;
            } elseif ($c === '(') { $out[] = ['lp', $c, $i]; $i++; }
            elseif ($c === ')') { $out[] = ['rp', $c, $i]; $i++; }
            elseif ($c === ',') { $out[] = ['comma', $c, $i]; $i++; }
            else throw new InvalidArgumentException('"' . mb_substr(substr($text, $i), 0, 1) . '" cannot be used in a formula (character ' . ($i + 1) . '). Use numbers, the names listed, + - * / ( ) and max, min, ceil, floor, round, abs.');
            if (count($out) > self::MAX_TOKENS) throw new InvalidArgumentException('The formula is too long.');
        }
        return $out;
    }

    private function peek(): ?array { return $this->tokens[$this->pos] ?? null; }

    private function expression(): array
    {
        if (++$this->depth > self::MAX_DEPTH) throw new InvalidArgumentException('The formula has too many brackets inside one another.');
        $node = $this->term();
        while (($t = $this->peek()) && $t[0] === 'op' && ($t[1] === '+' || $t[1] === '-')) {
            $this->pos++;
            $node = ['op', $t[1], $node, $this->term()];
        }
        $this->depth--;
        return $node;
    }

    private function term(): array
    {
        $node = $this->unary();
        while (($t = $this->peek()) && $t[0] === 'op' && ($t[1] === '*' || $t[1] === '/')) {
            $this->pos++;
            $node = ['op', $t[1], $node, $this->unary()];
        }
        return $node;
    }

    private function unary(): array
    {
        $t = $this->peek();
        if ($t && $t[0] === 'op' && ($t[1] === '-' || $t[1] === '+')) {
            $this->pos++;
            if (++$this->depth > self::MAX_DEPTH) throw new InvalidArgumentException('The formula has too many signs in a row.');
            $inner = $this->unary();
            $this->depth--;
            return $t[1] === '-' ? ['neg', $inner] : $inner;
        }
        return $this->primary();
    }

    private function primary(): array
    {
        $t = $this->peek();
        if (!$t) throw new InvalidArgumentException('The formula ends too soon.');
        if ($t[0] === 'num') { $this->pos++; return ['num', $t[1]]; }
        if ($t[0] === 'lp') {
            $this->pos++;
            $node = $this->expression();
            $this->expect('rp', ')');
            return $node;
        }
        if ($t[0] === 'name') {
            $this->pos++;
            $next = $this->peek();
            if ($next && $next[0] === 'lp') {
                if (!isset(self::FUNCTIONS[$t[1]])) throw new InvalidArgumentException('"' . $t[1] . '" is not a function here. Use max, min, ceil, floor, round or abs.');
                $this->pos++;
                $args = [];
                if (($this->peek()[0] ?? null) !== 'rp') {
                    $args[] = $this->expression();
                    while (($this->peek()[0] ?? null) === 'comma') { $this->pos++; $args[] = $this->expression(); }
                }
                $this->expect('rp', ')');
                [$lo, $hi] = self::FUNCTIONS[$t[1]];
                if (count($args) < $lo || count($args) > $hi) {
                    throw new InvalidArgumentException($t[1] . '( ) takes ' . ($lo === $hi ? $lo : "$lo to $hi") . ' value' . ($hi === 1 ? '' : 's') . '.');
                }
                return ['fn', $t[1], $args];
            }
            if (!isset(self::VARIABLES[$t[1]])) {
                throw new InvalidArgumentException('"' . $t[1] . '" is not a name the formula knows. Use: ' . implode(', ', array_keys(self::VARIABLES)) . '.');
            }
            return ['var', $t[1]];
        }
        throw new InvalidArgumentException('Unexpected "' . $t[1] . '" at character ' . ($t[2] + 1) . '.');
    }

    private function expect(string $type, string $text): void
    {
        $t = $this->peek();
        if (!$t || $t[0] !== $type) throw new InvalidArgumentException('A "' . $text . '" is missing' . ($t ? ' before character ' . ($t[2] + 1) : ' at the end') . '.');
        $this->pos++;
    }

    // ── Evaluating ────────────────────────────────────────────────────────────

    private static function run(array $n, array $vars): float
    {
        switch ($n[0]) {
            case 'num': return (float)$n[1];
            case 'var': return (float)($vars[$n[1]] ?? 0);
            case 'neg': return -self::run($n[1], $vars);
            case 'op':
                $a = self::run($n[2], $vars);
                $b = self::run($n[3], $vars);
                return match ($n[1]) {
                    '+' => $a + $b,
                    '-' => $a - $b,
                    '*' => $a * $b,
                    '/' => abs($b) < 1e-12 ? 0.0 : $a / $b,
                };
            case 'fn':
                $args = array_map(fn($x) => self::run($x, $vars), $n[2]);
                return match ($n[1]) {
                    'max'   => max($args),
                    'min'   => min($args),
                    'ceil'  => ceil(round($args[0], 9)),
                    'floor' => floor(round($args[0], 9)),
                    'round' => round($args[0], (int)max(0, min(6, $args[1] ?? 0))),
                    'abs'   => abs($args[0]),
                };
        }
        throw new InvalidArgumentException('The formula could not be worked out.');
    }
}
