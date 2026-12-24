<?php
declare(strict_types=1);

/**
 * MySQL hands DECIMAL columns to PHP as strings (native prepares keep them
 * exact). The browser wants numbers, so each controller names the columns it
 * returns as quantities/money/flags and they are cast once, here.
 */
final class Cast
{
    /** @param string[] $floats @param string[] $bools @param string[] $ints */
    public static function row(?array $row, array $floats = [], array $bools = [], array $ints = []): ?array
    {
        if ($row === null) return null;
        foreach ($floats as $k) {
            if (array_key_exists($k, $row) && $row[$k] !== null) $row[$k] = (float)$row[$k];
        }
        foreach ($bools as $k) {
            if (array_key_exists($k, $row)) $row[$k] = (bool)(int)$row[$k];
        }
        foreach ($ints as $k) {
            if (array_key_exists($k, $row) && $row[$k] !== null) $row[$k] = (int)$row[$k];
        }
        return $row;
    }

    public static function rows(array $rows, array $floats = [], array $bools = [], array $ints = []): array
    {
        return array_map(fn($r) => self::row($r, $floats, $bools, $ints), $rows);
    }

    /** Counts per tab for a list header: [value => count] from a GROUP BY. */
    public static function counts(string $sql, array $params, string $keyCol = 'k', string $countCol = 'c'): array
    {
        $out = [];
        foreach (Database::fetchAll($sql, $params) as $r) {
            $out[(string)$r[$keyCol]] = (int)$r[$countCol];
        }
        return $out;
    }
}
