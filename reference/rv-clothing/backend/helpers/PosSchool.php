<?php
declare(strict_types=1);

/** School attribution for POS sales and returns follows the original bill. */
final class PosSchool
{
    private static function eventQuery(string $location, string $billedAt): string
    {
        return "SELECT e.id FROM stall_events e WHERE e.location_id = $location
            AND e.status IN ('open','closing','closed')
            AND $billedAt >= e.open_date
            AND (e.closed_at IS NULL OR $billedAt <= e.closed_at)
            ORDER BY e.open_date DESC, e.id DESC LIMIT 1";
    }

    public static function event(int $location, string $billedAt): ?array
    {
        return Database::fetch('SELECT pe.id, pe.school_id FROM (SELECT CAST(? AS DATETIME) AS billed_at, ? AS location_id) sale
            JOIN stall_events pe ON pe.id = (' . self::eventQuery('sale.location_id', 'sale.billed_at') . ')', [$billedAt, $location]);
    }

    /** Bills without a saved event use their original location and sale time. */
    public static function eventJoin(): string
    {
        return ' LEFT JOIN stall_events pe ON pe.id = COALESCE(b.stall_event_id, ('
            . self::eventQuery('b.location_id', 'b.billed_at') . '))';
    }

    public const SCHOOL = 'COALESCE(b.school_id, pe.school_id, it.school_id)';
}
