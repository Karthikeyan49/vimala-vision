<?php
declare(strict_types=1);

/**
 * Paging, sorting and counting for list endpoints.
 *
 * A list endpoint that returns its whole table and lets the browser filter it
 * is fine at forty rows and not at thousands of orders. Rather than write the same LIMIT/OFFSET and
 * the same COUNT twenty times, each with its own subtly different idea of what
 * `per_page` means, the mechanics live here and the controllers keep only their
 * own filters.
 *
 * The call splits the query in two on purpose:
 *
 *   $selectList  'o.*, h.name AS hub_name'
 *   $fromWhere   'FROM operators o LEFT JOIN hubs h ON ... WHERE o.tenant_id = ?'
 *
 * because the count must NOT carry the select list. Correlated subqueries in
 * the columns — and several controllers have them — would otherwise be
 * evaluated once per row purely to be thrown away.
 *
 * SORTING IS THE SECURITY-CRITICAL PART. `sort` is a KEY into a whitelist the
 * controller declares; the SQL expression it maps to never comes from the
 * request. An unknown key silently falls back to the default rather than
 * erroring, so a stale bookmark degrades instead of breaking.
 *
 * LIMIT/OFFSET are interpolated as cast integers rather than bound. The PDO
 * connection runs with ATTR_EMULATE_PREPARES => false, and MariaDB rejects a
 * string placeholder in LIMIT; `(int)` is the guard that makes interpolation
 * safe here.
 */
class ListQuery
{
    /** What the per-page dropdown offers. Anything else is coerced to 25. */
    public const PAGE_SIZES = [25, 50, 75, 100, 200];

    public const DEFAULT_PAGE_SIZE = 25;

    /**
     * The ceiling on `per_page=all`. Exports and record pickers need every
     * matching row in one call; they do not need an unbounded one. 5000 covers
     * a picker's list with room to spare and still refuses to stream a
     * runaway join into memory.
     */
    public const MAX_ALL = 5000;

    /**
     * The highest page number that will be honoured.
     *
     * `(page - 1) * per_page` is a plain integer multiplication, so a page number
     * near PHP_INT_MAX overflowed it into a float and the (int) cast below then
     * wrapped to a NEGATIVE offset — MariaDB rejects `OFFSET -9223372036854775808`
     * outright, so `?page=9223372036854775807` was a 500 on every list endpoint
     * in the app. Capping the page is the fix rather than clamping the offset:
     * MAX_ALL rows is the most any single call can return, so a page past this
     * ceiling could never have held a row anyway.
     */
    public const MAX_PAGE = 1000000;

    /**
     * Run a list query with paging and sorting applied.
     *
     * @param  array<string,string> $sortable    sort key => SQL expression
     * @param  string               $defaultSort a key that MUST exist in $sortable
     * @param  string               $groupBy     e.g. 'GROUP BY o.id' — changes how the count is taken
     * @param  ?string              $countFromWhere a cheaper FROM/WHERE with the SAME rows and params for
     *                                          COUNT(*) — e.g. without joins that only feed the select list
     *                                          (inner joins on NOT NULL foreign keys never change the count)
     * @return array{0: array<int,array<string,mixed>>, 1: array<string,mixed>}
     */
    public static function run(
        Request $request,
        string $selectList,
        string $fromWhere,
        array $params,
        array $sortable,
        string $defaultSort,
        string $defaultDir = 'asc',
        string $groupBy = '',
        ?string $countFromWhere = null,
        ?string $idColumn = null
    ): array {
        [$page, $perPage, $isAll] = self::paging($request);

        /*
         * `id` is a sort key on EVERY list, without each controller declaring it.
         *
         * The product owner's rule is that a list opens on the most recently
         * added row. Expressing that as `'id' => 'o.id'` in fourteen SORTABLE
         * maps means hand-copying fourteen table aliases, and an alias typed
         * wrong here is not a compile error — it is a 500 on a live list page.
         * idColumnFor() already works the alias out from the FROM clause to
         * build the tiebreak, and it is the same answer, so the key is injected
         * from there instead of transcribed.
         *
         * Injected only when the controller has not defined its own `id`, so a
         * controller whose list needs something else by that name still wins.
         */
        if (!isset($sortable['id'])) {
            $sortable['id'] = $idColumn ?? self::idColumnFor($fromWhere);
        }

        [$sortKey, $dir]          = self::sorting($request, $sortable, $defaultSort, $defaultDir);

        // sorting() resolves an unknown REQUEST key back to $defaultSort, but
        // nothing checked that the default is itself in the whitelist. When a
        // caller mistypes it the ORDER BY below is built from a missing array
        // entry and MySQL is handed "ORDER BY  ASC" — a 500 that reads as a
        // broken list page rather than as the typo it is. Every call site passes
        // a valid key today; this keeps a future one from taking the page down.
        if (!isset($sortable[$sortKey])) {
            $sortKey = (string)(array_key_first($sortable) ?? '');
            if ($sortKey === '' || !isset($sortable[$sortKey])) {
                error_log('[ListQuery] No usable sort column for: ' . $fromWhere);
                Response::error('List sorting is misconfigured for this endpoint', 500);
            }
        }

        // A grouped query collapses rows, so COUNT(*) over the ungrouped FROM
        // counts the wrong thing. Wrapping is the only correct answer.
        $countSql = $groupBy !== ''
            ? 'SELECT COUNT(*) AS c FROM (SELECT 1 ' . $fromWhere . ' ' . $groupBy . ') grouped'
            : 'SELECT COUNT(*) AS c ' . ($countFromWhere ?? $fromWhere);

        $total = (int)(Database::fetch($countSql, $params)['c'] ?? 0);

        // A stable tiebreak, always. Without it MySQL is free to order equal keys
        // differently between two calls, and a row can then appear on page 1 and
        // again on page 2, or on neither — which reads as data loss rather than
        // as a sort quirk.
        //
        // Appended unconditionally. An earlier version skipped it when the sort
        // expression looked like an id, which was wrong twice over: it skipped
        // valid cases (a subquery mentioning `pr.id` is not sorted BY an id) and
        // a redundant second key costs nothing when the first is already unique.
        //
        // The tiebreak follows the SAME direction as the sort, and that matters
        // more than it looks. It was pinned to ASC, so a list sorted newest-first
        // read `ORDER BY t.created_at DESC, t.id ASC` — and every group of rows
        // sharing a timestamp came back OLDEST-first inside that group. Tickets
        // raised in the same second, or any batch imported with one timestamp,
        // put the most recent row at the BOTTOM of its group. On a ticket board
        // where the newest call must be on top, that is not a sort quirk; it is
        // the wrong ticket at the top of the screen.
        $orderBy = ' ORDER BY ' . self::directed($sortable[$sortKey], strtoupper($dir))
                 . ', ' . ($idColumn ?? self::idColumnFor($fromWhere)) . ' ' . strtoupper($dir);

        $limit  = $isAll ? self::MAX_ALL : $perPage;
        $offset = $isAll ? 0 : ($page - 1) * $perPage;

        $rows = Database::fetchAll(
            'SELECT ' . $selectList . ' ' . $fromWhere . ' ' . $groupBy . $orderBy
                . ' LIMIT ' . (int)$limit . ' OFFSET ' . (int)$offset,
            $params
        );

        return [$rows, [
            'page'        => $isAll ? 1 : $page,
            'per_page'    => $isAll ? self::MAX_ALL : $perPage,
            'total'       => $total,
            'total_pages' => $isAll ? 1 : max(1, (int)ceil($total / $perPage)),
            'sort'        => $sortKey,
            'dir'         => $dir,
        ]];
    }

    /**
     * The requested page window.
     *
     * @return array{0:int,1:int,2:bool} page, per_page, is-all
     */
    public static function paging(Request $request): array
    {
        $raw = (string)$request->query('per_page', (string)self::DEFAULT_PAGE_SIZE);

        if (strtolower(trim($raw)) === 'all') {
            return [1, self::MAX_ALL, true];
        }

        $perPage = (int)$raw;
        if (!in_array($perPage, self::PAGE_SIZES, true)) {
            $perPage = self::DEFAULT_PAGE_SIZE;
        }

        // Clamped at both ends — see MAX_PAGE for why the upper bound matters.
        $page = max(1, min(self::MAX_PAGE, (int)$request->query('page', 1)));

        return [$page, $perPage, false];
    }

    /**
     * The requested sort, resolved against the whitelist.
     *
     * @param  array<string,string> $sortable
     * @return array{0:string,1:string} sort key, direction
     */
    public static function sorting(Request $request, array $sortable, string $defaultSort, string $defaultDir = 'asc'): array
    {
        $key = (string)$request->query('sort', '');
        if (!isset($sortable[$key])) {
            $key = $defaultSort;
        }

        $dir = strtolower((string)$request->query('dir', $defaultDir));
        if ($dir !== 'asc' && $dir !== 'desc') {
            $dir = $defaultDir;
        }

        return [$key, $dir];
    }

    /**
     * The primary key to break ties on, inferred from the FROM clause alias.
     *
     * `FROM operators o LEFT JOIN ...` gives `o.id`. When there is no alias the
     * table name itself is the qualifier. Only ever reads a token the
     * controller wrote, never one from the request.
     */
    /**
     * Give every key of a sort expression the list's direction. "a, b DESC" used to
     * sort `a` ascending whatever was asked (sales by date came oldest-first, and
     * order numbers 9 before 10 when sorted high to low). A key that states its own
     * ASC/DESC keeps it, e.g. "(x IS NULL) ASC, x" keeps empty values last.
     */
    public static function directed(string $expr, string $dir): string
    {
        $parts = [];
        $depth = 0;
        $start = 0;
        $len = strlen($expr);
        for ($i = 0; $i < $len; $i++) {
            $ch = $expr[$i];
            if ($ch === '(') $depth++;
            elseif ($ch === ')') $depth--;
            elseif ($ch === ',' && $depth === 0) { $parts[] = substr($expr, $start, $i - $start); $start = $i + 1; }
        }
        $parts[] = substr($expr, $start);
        return implode(', ', array_map(function (string $p) use ($dir) {
            $p = trim($p);
            return preg_match('/\s(ASC|DESC)$/i', $p) ? $p : $p . ' ' . $dir;
        }, $parts));
    }

    private static function idColumnFor(string $fromWhere): string
    {
        if (preg_match('/\bFROM\s+`?([A-Za-z0-9_]+)`?(?:\s+(?:AS\s+)?([A-Za-z0-9_]+))?/i', $fromWhere, $m)) {
            $alias = $m[2] ?? '';
            // Guard against matching the next keyword as an alias.
            if ($alias !== '' && !in_array(strtoupper($alias), ['WHERE', 'LEFT', 'INNER', 'JOIN', 'RIGHT', 'ORDER', 'GROUP', 'ON'], true)) {
                return $alias . '.id';
            }
            return $m[1] . '.id';
        }
        return 'id';
    }
}
