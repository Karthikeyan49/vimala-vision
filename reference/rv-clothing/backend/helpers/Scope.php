<?php
declare(strict_types=1);

/**
 * Where a user may act (FR-007, UAT-17). Permission says WHAT; Scope says WHERE.
 *
 * users.all_locations = 1 → every location (null below means "no restriction").
 * Otherwise only the locations in user_locations. Every list that shows stock,
 * transfers, bills or work orders filters with sql(); every write that touches
 * a location calls assert() first, so a cashier at Karur Shop can neither see
 * nor move Namakkal stock even by editing a request.
 */
final class Scope
{
    /** @var array<int, ?int[]> */
    private static array $cache = [];

    /** @return ?int[] null = all locations. */
    public static function locations(?array $user): ?array
    {
        if (!$user) return [];
        if ((int)($user['all_locations'] ?? 0) === 1) return null;
        $id = (int)$user['user_id'];
        if (!array_key_exists($id, self::$cache)) {
            self::$cache[$id] = array_map('intval', Database::fetchColumn(
                'SELECT location_id FROM user_locations WHERE user_id = ?', [$id]
            ));
        }
        return self::$cache[$id];
    }

    public static function allows(?array $user, int $locationId): bool
    {
        $ids = self::locations($user);
        return $ids === null || in_array($locationId, $ids, true);
    }

    public static function assert(Request $request, int $locationId, string $what = 'this location'): void
    {
        if (!self::allows($request->user, $locationId)) {
            Audit::denied($request, 'location:' . $locationId);
            throw AppException::forbidden("You do not have access to $what.");
        }
    }

    /**
     * " AND <col> IN (…)" for the user's locations, or "" when unrestricted.
     * Appends the ids to $params. A user with no location at all matches nothing.
     */
    public static function sql(?array $user, string $column, array &$params): string
    {
        $ids = self::locations($user);
        if ($ids === null) return '';
        if (!$ids) return ' AND 1 = 0';
        array_push($params, ...$ids);
        return " AND $column IN (" . Database::placeholders($ids) . ')';
    }

    /** Same, for two columns where either may match (a transfer FROM or TO my shop). */
    public static function sqlEither(?array $user, string $colA, string $colB, array &$params): string
    {
        $ids = self::locations($user);
        if ($ids === null) return '';
        if (!$ids) return ' AND 1 = 0';
        $ph = Database::placeholders($ids);
        array_push($params, ...$ids, ...$ids);
        return " AND ($colA IN ($ph) OR $colB IN ($ph))";
    }

    public static function forget(int $userId): void
    {
        unset(self::$cache[$userId]);
    }
}
