<?php
declare(strict_types=1);

/**
 * the business — compiles a report definition into SQL and runs it.
 *
 * ─────────────────────────────────────────────────────────────────────────────
 * THE SAFETY ARGUMENT, in full, because this is the one class in the app that
 * builds a query shape from user input.
 *
 * A report builder is, structurally, a request to let somebody compose a query.
 * The naive implementations of that idea all end in the same place: a string
 * from the browser reaching MariaDB. This one cannot, and the reason is a single
 * rule applied without exception —
 *
 *      NOTHING IN THE REQUEST EVER BECOMES SQL. It is either a KEY that selects
 *      SQL written in ReportCatalog, or it is a VALUE that is bound.
 *
 * Concretely, for every part of a definition:
 *
 *   dataset      a key into ReportCatalog::datasets(). Unknown ⇒ 422. The FROM
 *                and its joins are read from the catalogue, never assembled.
 *   columns[]    keys into the dataset's `fields`. The expression comes from the
 *                catalogue; the alias is the KEY, and ReportCatalog::selfCheck()
 *                proves every key matches /^[a-z][a-z0-9_]{0,47}$/, so an alias
 *                can never carry a backtick or a space.
 *   group_by[]   the same keys, further restricted to fields marked groupable.
 *   measures[]   keys into `measures`. Aggregate expressions, catalogue-owned.
 *   filters[]    .field is a key; .op is a key into OPERATORS below, whose values
 *                are the only comparison strings that exist; .value is ALWAYS
 *                bound with `?`. For IN, the placeholder run is built from
 *                count($values) — an integer — never from the values.
 *   sort/dir     sort is a key resolved against the same whitelists (ListQuery's
 *                rule, verbatim); dir is asc or desc and nothing else.
 *   from/to      matched against /^\d{4}-\d{2}-\d{2}$/ and then bound anyway.
 *   date_field   a key into the dataset's `date_fields`.
 *   tenant       NEVER from the request. Always Database::tenantId(), bound.
 *
 * The only values interpolated rather than bound are LIMIT and OFFSET, cast with
 * (int) — the same exception ListQuery makes, for the same reason: the PDO
 * connection runs ATTR_EMULATE_PREPARES => false and MariaDB refuses a string
 * placeholder in LIMIT. The cast is the guard.
 *
 * A saved report row is treated exactly like a fresh request. It is re-validated
 * against the catalogue on every run rather than trusted because it was
 * validated once on write — so a definition edited directly in the database,
 * or one left behind by a catalogue field that has since been removed, fails
 * closed instead of executing.
 * ─────────────────────────────────────────────────────────────────────────────
 *
 * WHY THE LIMITS BELOW EXIST. An unbounded builder is a denial-of-service tool
 * pointed at shared hosting: forty group-by columns over a year of tickets will
 * take the site down without a single character of injected SQL. The caps are
 * generous enough that no real report meets them and tight enough that a
 * pathological one is refused rather than served slowly.
 */
class ReportEngine
{
    /** Comparison keys the request may name → the SQL each one means. */
    private const OPERATORS = [
        'eq'       => '=',
        'ne'       => '<>',
        'gt'       => '>',
        'gte'      => '>=',
        'lt'       => '<',
        'lte'      => '<=',
        'contains' => 'LIKE',
        'starts'   => 'LIKE',
        'ends'     => 'LIKE',
        'in'       => 'IN',
        'not_in'   => 'NOT IN',
        'between'  => 'BETWEEN',
        'is_null'  => 'IS NULL',
        'not_null' => 'IS NOT NULL',
    ];

    /** Operators that take no value at all. */
    private const NULLARY = ['is_null', 'not_null'];

    /** Operators whose value is a list. */
    private const LIST_OPS = ['in', 'not_in'];

    public const PAGE_SIZES = [25, 50, 100, 200, 500];
    public const DEFAULT_PAGE_SIZE = 50;

    /** The ceiling on `per_page=all`. Matches ListQuery::MAX_ALL deliberately. */
    public const MAX_ROWS = 5000;

    /** Same overflow reasoning as ListQuery::MAX_PAGE — see that file. */
    private const MAX_PAGE = 100000;

    // Wide enough for any report's full column set — the Operators register
    // alone declares 56 — so "tick everything" runs instead of being refused.
    // Still bounded so a pathological request cannot ask for thousands.
    private const MAX_COLUMNS   = 100;
    private const MAX_FILTERS   = 25;
    private const MAX_GROUP_BY  = 6;
    private const MAX_MEASURES  = 20;
    private const MAX_IN_VALUES = 200;
    private const MAX_TEXT_LEN  = 200;

    /** The widest window any report may cover. Same 5 years the §10 reports use. */
    private const MAX_RANGE_DAYS = 5 * 366;

    /**
     * Named windows the UI offers. Resolved server-side so "this month" means
     * the same thing to the report as it does to the dashboard, regardless of
     * what timezone the browser thinks it is in.
     */
    public const RANGES = [
        'today', 'yesterday', 'last_7_days', 'last_30_days', 'last_90_days',
        'last_365_days', 'this_month', 'last_month', 'this_quarter',
        'this_year', 'last_year', 'all_time', 'custom',
    ];

    /**
     * Run a definition.
     *
     * @param  array $definition  dataset, columns, filters, group_by, measures,
     *                            date_field, range/from/to, sort, dir, page, per_page
     * @return array              the full result envelope the frontend renders
     */
    public static function run(array $definition): array
    {
        $plan = self::compile($definition);

        $total = (int)(Database::fetch($plan['count_sql'], $plan['params'])['c'] ?? 0);

        $rows = $total > 0
            ? Database::fetchAll($plan['sql'], $plan['params'])
            : [];

        // Grand totals for a grouped report. Run as its own query rather than
        // summed in PHP, because a percentage or an average cannot be re-derived
        // from the page of rows on screen — averaging the averages is a different
        // and wrong number, and it is the classic way a report footer lies.
        $totals = null;
        if ($plan['mode'] === 'summary' && $plan['totals_sql'] !== null && $total > 0) {
            $totals = Database::fetch($plan['totals_sql'], $plan['params']) ?: null;
            if ($totals !== null) {
                $totals = self::castRow($totals, $plan['columns']);
            }
        }

        return [
            'mode'          => $plan['mode'],
            'dataset'       => $plan['dataset'],
            'dataset_label' => $plan['dataset_label'],
            'columns'       => $plan['columns'],
            'rows'          => array_map(static fn(array $r): array => self::castRow($r, $plan['columns']), $rows),
            'totals'        => $totals,
            'window'        => $plan['window'],
            'applied'       => $plan['applied'],
            'pagination'    => [
                'page'        => $plan['page'],
                'per_page'    => $plan['per_page'],
                'total'       => $total,
                'total_pages' => max(1, (int)ceil($total / max(1, $plan['per_page']))),
            ],
        ];
    }

    /**
     * Validate a definition and build the SQL for it.
     *
     * Split out from run() so a saved report can be checked on write without
     * touching the database, and so the whole compilation is testable as pure
     * string work.
     */
    public static function compile(array $definition): array
    {
        $dsKey = self::str($definition['dataset'] ?? '');
        $ds    = ReportCatalog::dataset($dsKey);
        if ($ds === null) {
            Response::error('Unknown report subject: ' . ($dsKey === '' ? '(none given)' : $dsKey), 422);
        }

        $groupBy  = self::resolveGroupBy($definition, $ds, $dsKey);
        $isSummary = $groupBy !== [];

        // Output columns. A grouped report shows its grouping keys and its
        // measures and nothing else — a detail column alongside an aggregate is
        // either meaningless or a silent ONLY_FULL_GROUP_BY error waiting for the
        // first server that has it switched on.
        $columns = $isSummary
            ? self::resolveSummaryColumns($definition, $ds, $dsKey, $groupBy)
            : self::resolveDetailColumns($definition, $ds, $dsKey);

        [$where, $params, $applied] = self::resolveFilters($definition, $ds);

        // Tenancy. Prepended, from the session, never from the definition.
        array_unshift($where, $ds['tenant_col'] . ' = ?');
        array_unshift($params, Database::tenantId());

        // A dataset may scope itself to part of its table — the Assets report
        // covers `machines` rows of class 'asset' and nothing else. It is a
        // constant from the catalogue, never from the request, so it carries no
        // placeholder and cannot be widened by a filter the user sends.
        if (!empty($ds['base_where'])) {
            $where[] = '(' . $ds['base_where'] . ')';
        }

        $window = self::resolveWindow($definition, $ds);
        if ($window['from'] !== null && $window['to'] !== null) {
            // The same days as DATE(expr) BETWEEN from AND to, written so an
            // index on the column can be used: wrapping the column in DATE()
            // made every dashboard card read the whole table (checklist 4.1 —
            // 117k rows per card on three years of tickets). Every date field
            // in ReportCatalog is a DATE or DATETIME column, for which the two
            // forms match exactly; NULL fails both.
            $expr    = $ds['date_fields'][$window['field']]['sql'];
            $where[] = '(' . $expr . ' >= ? AND ' . $expr . ' < ?)';
            $params[] = $window['from'];
            $params[] = date('Y-m-d', strtotime($window['to'] . ' +1 day'));
        }

        $fromWhere = $ds['from'] . ' WHERE ' . implode(' AND ', $where);

        $selectList = implode(', ', array_map(
            static fn(array $c): string => $c['sql'] . ' AS `' . $c['key'] . '`',
            $columns
        ));

        $groupSql = '';
        if ($isSummary) {
            // Grouped by the EXPRESSION rather than the alias. MySQL accepts the
            // alias, standard SQL does not, and a strict mode somewhere down the
            // line should not be able to break every grouped report at once.
            $groupSql = ' GROUP BY ' . implode(', ', array_map(
                static fn(string $k): string => $ds['fields'][$k]['sql'],
                $groupBy
            ));
        }

        [$sortKey, $dir] = self::resolveSort($definition, $ds, $columns, $isSummary);
        $sortExpr = self::exprForOutputKey($sortKey, $columns);

        // A stable tiebreak, always — ListQuery's reasoning applies unchanged: a
        // row that appears on page 1 and again on page 2 reads as data loss.
        // Grouped output breaks ties on the first grouping key (unique by
        // construction within the group set); detail output on the driving
        // table's id, inferred from the catalogue's own FROM clause and never
        // from anything a request supplied.
        $tiebreak = $isSummary
            ? $ds['fields'][$groupBy[0]]['sql']
            : self::idColumnFor($ds['from']);

        $orderSql = ' ORDER BY ' . $sortExpr . ' ' . $dir
                  . ($tiebreak === $sortExpr ? '' : ', ' . $tiebreak . ' ' . $dir);

        [$page, $perPage] = self::resolvePaging($definition);
        $offset = ($page - 1) * $perPage;

        $countSql = $isSummary
            ? 'SELECT COUNT(*) AS c FROM (SELECT 1 ' . $fromWhere . $groupSql . ') grouped'
            : 'SELECT COUNT(*) AS c ' . $fromWhere;

        // Only the measure columns, ungrouped — the honest footer.
        $totalsSql = null;
        if ($isSummary) {
            $measureCols = array_values(array_filter($columns, static fn(array $c): bool => $c['role'] === 'measure'));
            if ($measureCols !== []) {
                $totalsSql = 'SELECT ' . implode(', ', array_map(
                    static fn(array $c): string => $c['sql'] . ' AS `' . $c['key'] . '`',
                    $measureCols
                )) . ' ' . $fromWhere;
            }
        }

        return [
            'mode'          => $isSummary ? 'summary' : 'detail',
            'dataset'       => $dsKey,
            'dataset_label' => $ds['label'],
            'columns'       => $columns,
            'params'        => $params,
            'page'          => $page,
            'per_page'      => $perPage,
            'window'        => $window,
            'applied'       => $applied + ['sort' => $sortKey, 'dir' => strtolower($dir), 'group_by' => $groupBy],
            'count_sql'     => $countSql,
            'totals_sql'    => $totalsSql,
            // LIMIT/OFFSET interpolated as cast ints — see the class docblock.
            'sql'           => 'SELECT ' . $selectList . ' ' . $fromWhere . $groupSql . $orderSql
                             . ' LIMIT ' . (int)$perPage . ' OFFSET ' . (int)$offset,
        ];
    }

    /**
     * The measures for a filtered set, ungrouped — one row of numbers.
     *
     * This is what a dashboard card is: the same subject, the same filters and
     * the same window as a report, with the grouping taken away. Sharing the
     * compiler means a card and the report you reach by clicking it can never
     * disagree, which is the failure every dashboard eventually has — a tile
     * saying 14 above a list showing 11, because the two were written twice.
     *
     * @param  array $definition needs `dataset` and `measures`; filters/window optional
     * @return array<string,mixed> measure key => value, plus `_meta` labels
     */
    public static function aggregate(array $definition): array
    {
        $dsKey = self::str($definition['dataset'] ?? '');
        $ds    = ReportCatalog::dataset($dsKey);
        if ($ds === null) {
            Response::error('Unknown report subject: ' . ($dsKey === '' ? '(none given)' : $dsKey), 422);
        }

        // Grouping on the first groupable field, then throwing the group column
        // away, is how this reuses compile() without a second code path: the
        // measures resolve identically, and totals_sql is precisely the
        // ungrouped aggregate over the same FROM and WHERE.
        $groupable = null;
        foreach ($ds['fields'] as $k => $f) {
            if (($f['group'] ?? true) !== false) { $groupable = $k; break; }
        }
        if ($groupable === null) {
            Response::error('This subject cannot be summarised', 500);
        }

        // array_merge, not `+`: a caller passing an explicit empty group_by would
        // otherwise keep it, drop compile() into detail mode and leave
        // totals_sql null — a card that silently reads zero.
        $plan = self::compile(array_merge($definition, ['group_by' => [$groupable], 'page' => 1]));
        if ($plan['totals_sql'] === null) {
            return ['_meta' => []];
        }

        $row  = Database::fetch($plan['totals_sql'], $plan['params']) ?: [];
        $cols = array_values(array_filter($plan['columns'], static fn(array $c): bool => $c['role'] === 'measure'));
        $out  = self::castRow($row, $cols);

        $out['_meta'] = array_map(
            static fn(array $c): array => ['key' => $c['key'], 'label' => $c['label'], 'type' => $c['type']],
            $cols
        );
        return $out;
    }

    /**
     * compile() IS the validator.
     *
     * Every rejection inside it goes out as a 422 with the sentence explaining
     * which part of the definition is wrong, because Response::error() is
     * declared `never` and exits the request. So the save endpoint calls
     * compile() and simply proceeds if it returns: a definition that cannot run
     * is refused at save time rather than discovered by the next person who
     * opens the report.
     *
     * There is deliberately no `validate(): ?string` wrapper. It would have to
     * catch something Response never throws, and a method that can only ever
     * return null is a comforting lie about where the checking happens.
     */

    // ── definition resolution ────────────────────────────────────────────────

    /** @return string[] groupable field keys, in the order given */
    private static function resolveGroupBy(array $def, array $ds, string $dsKey): array
    {
        $raw = $def['group_by'] ?? [];
        if (!is_array($raw)) return [];

        $out = [];
        foreach ($raw as $k) {
            $k = self::str($k);
            if ($k === '') continue;
            if (!isset($ds['fields'][$k])) {
                Response::error("Cannot group $dsKey by '$k' — no such field", 422);
            }
            if (($ds['fields'][$k]['group'] ?? true) === false) {
                Response::error("'{$ds['fields'][$k]['label']}' holds a different value on every row, so grouping by it would just be the detail list", 422);
            }
            if (!in_array($k, $out, true)) $out[] = $k;
        }
        if (count($out) > self::MAX_GROUP_BY) {
            Response::error('A report can group by at most ' . self::MAX_GROUP_BY . ' columns', 422);
        }
        return $out;
    }

    /** @return array<int,array{key:string,label:string,type:string,sql:string,role:string}> */
    private static function resolveDetailColumns(array $def, array $ds, string $dsKey): array
    {
        $raw = $def['columns'] ?? [];
        if (!is_array($raw) || $raw === []) {
            $raw = $ds['default_columns'];
        }

        $out = [];
        foreach ($raw as $k) {
            $k = self::str($k);
            if ($k === '' || isset($out[$k])) continue;
            if (!isset($ds['fields'][$k])) {
                Response::error("$dsKey has no column called '$k'", 422);
            }
            $f = $ds['fields'][$k];
            $out[$k] = ['key' => $k, 'label' => $f['label'], 'type' => $f['type'], 'sql' => $f['sql'], 'role' => 'field'];
        }
        if ($out === []) {
            Response::error('Pick at least one column', 422);
        }
        if (count($out) > self::MAX_COLUMNS) {
            Response::error('A report can show at most ' . self::MAX_COLUMNS . ' columns', 422);
        }
        return array_values($out);
    }

    /**
     * Grouping keys first, then the measures. Order matters to the reader: the
     * thing being counted belongs on the left of the count.
     *
     * @param  string[] $groupBy
     * @return array<int,array{key:string,label:string,type:string,sql:string,role:string}>
     */
    private static function resolveSummaryColumns(array $def, array $ds, string $dsKey, array $groupBy): array
    {
        $out = [];
        foreach ($groupBy as $k) {
            $f = $ds['fields'][$k];
            $out[] = ['key' => $k, 'label' => $f['label'], 'type' => $f['type'], 'sql' => $f['sql'], 'role' => 'group'];
        }

        $raw = $def['measures'] ?? [];
        if (!is_array($raw) || $raw === []) {
            // Grouping with no measure named is a request to count. Anything else
            // would return a list of distinct values, which nobody asked for.
            $raw = array_key_exists('count', $ds['measures']) ? ['count'] : [array_key_first($ds['measures'])];
        }

        $seen = [];
        foreach ($raw as $k) {
            $k = self::str($k);
            if ($k === '' || isset($seen[$k])) continue;
            if (!isset($ds['measures'][$k])) {
                Response::error("$dsKey has no measure called '$k'", 422);
            }
            $seen[$k] = true;
            $m = $ds['measures'][$k];
            $out[] = ['key' => $k, 'label' => $m['label'], 'type' => $m['type'], 'sql' => $m['sql'], 'role' => 'measure'];
        }

        if (count($seen) > self::MAX_MEASURES) {
            Response::error('A report can show at most ' . self::MAX_MEASURES . ' measures', 422);
        }
        return $out;
    }

    /**
     * Turn the filter list into WHERE fragments and bound parameters.
     *
     * @return array{0:string[],1:array<int,mixed>,2:array<string,mixed>}
     */
    private static function resolveFilters(array $def, array $ds): array
    {
        $raw = $def['filters'] ?? [];
        if (!is_array($raw)) $raw = [];
        if (count($raw) > self::MAX_FILTERS) {
            Response::error('A report can carry at most ' . self::MAX_FILTERS . ' filters', 422);
        }

        $where   = [];
        $params  = [];
        $applied = [];

        foreach ($raw as $f) {
            if (!is_array($f)) continue;

            $key = self::str($f['field'] ?? '');
            $op  = self::str($f['op'] ?? 'eq');

            if ($key === '') continue;
            if (!isset($ds['fields'][$key])) {
                Response::error("Cannot filter on '$key' — no such field", 422);
            }
            $field = $ds['fields'][$key];
            if (($field['filter'] ?? true) === false) {
                Response::error("'{$field['label']}' cannot be filtered on", 422);
            }
            if (!isset(self::OPERATORS[$op])) {
                Response::error("Unknown comparison '$op'", 422);
            }

            $expr  = $field['sql'];
            $value = $f['value'] ?? null;

            if (in_array($op, self::NULLARY, true)) {
                $where[]   = $expr . ' ' . self::OPERATORS[$op];
                $applied[] = ['field' => $key, 'label' => $field['label'], 'op' => $op, 'value' => null];
                continue;
            }

            if (in_array($op, self::LIST_OPS, true)) {
                $values = is_array($value) ? array_values($value) : [$value];
                $values = array_values(array_filter($values, static fn($v): bool => $v !== null && $v !== ''));
                if ($values === []) {
                    // An empty IN list is not a filter. Dropping it is right:
                    // rendering it as `IN ()` is a syntax error, and rendering it
                    // as "match nothing" silently empties a report the user
                    // believes they only partly filtered.
                    continue;
                }
                if (count($values) > self::MAX_IN_VALUES) {
                    Response::error("Too many values for '{$field['label']}' — at most " . self::MAX_IN_VALUES, 422);
                }
                foreach ($values as $v) {
                    $params[] = self::coerce($v, $field);
                }
                // The placeholder run is built from an integer count. There is no
                // path by which a value reaches the SQL string here.
                $holders = implode(', ', array_fill(0, count($values), '?'));
                $where[] = $expr . ' ' . self::OPERATORS[$op] . ' (' . $holders . ')';
                $applied[] = ['field' => $key, 'label' => $field['label'], 'op' => $op, 'value' => $values];
                continue;
            }

            if ($op === 'between') {
                $pair = is_array($value) ? array_values($value) : [];
                if (count($pair) !== 2 || $pair[0] === null || $pair[1] === null || $pair[0] === '' || $pair[1] === '') {
                    Response::error("'{$field['label']}' between needs two values", 422);
                }
                $where[]  = $expr . ' BETWEEN ? AND ?';
                $params[] = self::coerce($pair[0], $field);
                $params[] = self::coerce($pair[1], $field);
                $applied[] = ['field' => $key, 'label' => $field['label'], 'op' => $op, 'value' => $pair];
                continue;
            }

            if ($value === null || $value === '') {
                // A filter with nothing in it is the UI's half-filled row, not an
                // instruction. Skipped rather than refused, so a user tabbing
                // through the builder does not hit an error for an empty box.
                continue;
            }

            if (in_array($op, ['contains', 'starts', 'ends'], true)) {
                $needle = self::escapeLike((string)$value);
                $bound  = match ($op) {
                    'starts' => $needle . '%',
                    'ends'   => '%' . $needle,
                    default  => '%' . $needle . '%',
                };
                $where[]  = $expr . " LIKE ? ESCAPE '\\\\'";
                $params[] = $bound;
                $applied[] = ['field' => $key, 'label' => $field['label'], 'op' => $op, 'value' => (string)$value];
                continue;
            }

            $where[]   = $expr . ' ' . self::OPERATORS[$op] . ' ?';
            $params[]  = self::coerce($value, $field);
            $applied[] = ['field' => $key, 'label' => $field['label'], 'op' => $op, 'value' => $value];
        }

        return [$where, $params, ['filters' => $applied]];
    }

    /**
     * Which date column the window applies to, and the two dates.
     *
     * Resolved server-side from a named range so "this month" is our month
     * and not the browser's — a technician's phone set to a different timezone
     * was otherwise able to produce a different report from the same button.
     */
    private static function resolveWindow(array $def, array $ds): array
    {
        $field = self::str($def['date_field'] ?? '');
        if (!isset($ds['date_fields'][$field])) {
            $field = $ds['default_date'];
        }

        $range = self::str($def['range'] ?? '');
        if (!in_array($range, self::RANGES, true)) {
            $range = 'custom';
        }

        $from = self::str($def['from'] ?? '');
        $to   = self::str($def['to'] ?? '');

        if ($range === 'all_time') {
            return ['field' => $field, 'label' => $ds['date_fields'][$field]['label'], 'range' => 'all_time', 'from' => null, 'to' => null];
        }

        if ($range !== 'custom') {
            [$from, $to] = self::namedRange($range);
        }

        // A custom range with nothing filled in means the whole history, which is
        // the honest reading of "the user did not choose a window". Refusing it
        // would make every all-time report impossible to express.
        if ($from === '' && $to === '') {
            return ['field' => $field, 'label' => $ds['date_fields'][$field]['label'], 'range' => 'all_time', 'from' => null, 'to' => null];
        }

        if ($from !== '' && !self::isDate($from)) Response::error('Start date must be YYYY-MM-DD', 422);
        if ($to   !== '' && !self::isDate($to))   Response::error('End date must be YYYY-MM-DD', 422);

        if ($from === '') $from = '1970-01-01';
        if ($to   === '') $to   = date('Y-m-d');

        if (strtotime($to) < strtotime($from)) {
            Response::error('The end date cannot be before the start date', 422);
        }
        if ((strtotime($to) - strtotime($from)) > self::MAX_RANGE_DAYS * 86400) {
            Response::error('A report cannot cover more than 5 years at once', 422);
        }

        return [
            'field' => $field,
            'label' => $ds['date_fields'][$field]['label'],
            'range' => $range,
            'from'  => $from,
            'to'    => $to,
        ];
    }

    /** @return array{0:string,1:string} from, to */
    private static function namedRange(string $range): array
    {
        $today = date('Y-m-d');
        return match ($range) {
            'today'         => [$today, $today],
            'yesterday'     => [date('Y-m-d', strtotime('-1 day')), date('Y-m-d', strtotime('-1 day'))],
            'last_7_days'   => [date('Y-m-d', strtotime('-6 days')),   $today],
            'last_30_days'  => [date('Y-m-d', strtotime('-29 days')),  $today],
            'last_90_days'  => [date('Y-m-d', strtotime('-89 days')),  $today],
            'last_365_days' => [date('Y-m-d', strtotime('-364 days')), $today],
            'this_month'    => [date('Y-m-01'), date('Y-m-t')],
            'last_month'    => [date('Y-m-01', strtotime('first day of last month')), date('Y-m-t', strtotime('last day of last month'))],
            'this_quarter'  => self::quarter(),
            'this_year'     => [date('Y-01-01'), date('Y-12-31')],
            'last_year'     => [date('Y-01-01', strtotime('-1 year')), date('Y-12-31', strtotime('-1 year'))],
            default         => [date('Y-m-01'), date('Y-m-t')],
        };
    }

    /** @return array{0:string,1:string} */
    private static function quarter(): array
    {
        $m     = (int)date('n');
        $start = (int)(floor(($m - 1) / 3) * 3) + 1;
        $from  = date('Y-m-01', mktime(0, 0, 0, $start, 1));
        $to    = date('Y-m-t',  mktime(0, 0, 0, $start + 2, 1));
        return [$from, $to];
    }

    /**
     * The sort, resolved against the whitelist.
     *
     * Exactly ListQuery::sorting()'s rule: `sort` is a KEY, an unknown one falls
     * back to the default rather than erroring, and the SQL it maps to never
     * comes from the request. The default is the first measure on a grouped
     * report — the number people came to see — and the first column otherwise.
     *
     * @return array{0:string,1:string}
     */
    private static function resolveSort(array $def, array $ds, array $columns, bool $isSummary): array
    {
        $valid = array_column($columns, 'key');

        $key = self::str($def['sort'] ?? '');
        if (!in_array($key, $valid, true)) {
            $key = '';
            if ($isSummary) {
                foreach ($columns as $c) {
                    if ($c['role'] === 'measure') { $key = $c['key']; break; }
                }
            }
            if ($key === '') $key = (string)($valid[0] ?? '');
        }
        if ($key === '') {
            // Unreachable — resolveDetailColumns refuses an empty column set —
            // but a report that silently sorts on nothing is worse than a 500.
            error_log('[ReportEngine] no sortable output column for dataset ' . ($ds['label'] ?? '?'));
            Response::error('This report has no column to sort on', 500);
        }

        $dir = strtolower(self::str($def['dir'] ?? ''));
        if ($dir !== 'asc' && $dir !== 'desc') {
            // Numbers descend, words ascend. A count sorted A→Z and a name sorted
            // largest-first are both the wrong default for their own type.
            $type = 'text';
            foreach ($columns as $c) {
                if ($c['key'] === $key) { $type = $c['type']; break; }
            }
            $dir = in_array($type, ['number', 'money', 'percent', 'date', 'datetime'], true) ? 'desc' : 'asc';
        }

        return [$key, strtoupper($dir)];
    }

    /** The SQL behind an output key. Only ever reads the compiled column list. */
    private static function exprForOutputKey(string $key, array $columns): string
    {
        foreach ($columns as $c) {
            if ($c['key'] === $key) return $c['sql'];
        }
        // resolveSort guarantees the key is one of these.
        return $columns[0]['sql'];
    }

    /** @return array{0:int,1:int} page, per_page */
    private static function resolvePaging(array $def): array
    {
        $raw = $def['per_page'] ?? self::DEFAULT_PAGE_SIZE;
        if (is_string($raw) && strtolower(trim($raw)) === 'all') {
            return [1, self::MAX_ROWS];
        }
        $perPage = (int)$raw;
        if (!in_array($perPage, self::PAGE_SIZES, true)) {
            $perPage = self::DEFAULT_PAGE_SIZE;
        }
        $page = max(1, min(self::MAX_PAGE, (int)($def['page'] ?? 1)));
        return [$page, $perPage];
    }

    // ── value handling ───────────────────────────────────────────────────────

    /**
     * A filter value, coerced to what its column actually holds.
     *
     * Every one of these is bound regardless, so this is not the injection
     * defence — it is a correctness and a clarity defence. Binding the string
     * "abc" against a DECIMAL column in MariaDB is a warning and a silent zero;
     * refusing it here says which box is wrong.
     */
    private static function coerce(mixed $value, array $field): mixed
    {
        $type = $field['type'];

        if (is_array($value) || is_object($value)) {
            Response::error("'{$field['label']}' expects a single value", 422);
        }

        if ($type === 'bool') {
            if (is_bool($value)) return $value ? 1 : 0;
            $s = strtolower(trim((string)$value));
            return in_array($s, ['1', 'true', 'yes', 'y'], true) ? 1 : 0;
        }

        if (in_array($type, ['number', 'money', 'percent'], true)) {
            if (!is_numeric($value)) {
                Response::error("'{$field['label']}' expects a number", 422);
            }
            return $value + 0;
        }

        if (in_array($type, ['date', 'datetime'], true)) {
            $s = trim((string)$value);
            if (!preg_match('/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2}(:\d{2})?)?$/', $s)) {
                Response::error("'{$field['label']}' expects a date like 2026-08-30", 422);
            }
            return $s;
        }

        $s = trim((string)$value);
        // Counted in characters where mbstring is present, bytes where it is not.
        // The difference matters here and only here: a Tamil customer name is
        // three bytes per character, so a byte cap would refuse a search term
        // that is well inside the limit a person can see.
        $len = function_exists('mb_strlen') ? mb_strlen($s) : strlen($s);
        if ($len > self::MAX_TEXT_LEN) {
            Response::error("'{$field['label']}' — value is too long", 422);
        }

        // An enum with a declared option list is checked against it. Not for
        // safety (the value is bound either way) but because a typo'd status
        // silently returning zero rows is the hardest kind of empty report to
        // debug from the other side of a phone call.
        if ($type === 'enum' && !empty($field['options']) && !in_array($s, $field['options'], true)) {
            Response::error("'{$field['label']}' must be one of: " . implode(', ', $field['options']), 422);
        }

        return $s;
    }

    /**
     * Neutralise LIKE wildcards inside a search term.
     *
     * Without this, a customer name containing '%' matches everything, and a
     * search for '_' matches every single character — which reads as the filter
     * being broken rather than as the wildcard it silently is.
     */
    private static function escapeLike(string $value): string
    {
        return str_replace(['\\', '%', '_'], ['\\\\', '\\%', '\\_'], $value);
    }

    /**
     * Give each cell the PHP type its column declares.
     *
     * PDO hands back every column as a string on this driver, so a count arrives
     * as "12" and JSON-encodes as a string. The frontend then cannot sum, sort or
     * format it without guessing, and one page of guessing per report is exactly
     * the sort of drift this engine exists to prevent.
     */
    private static function castRow(array $row, array $columns): array
    {
        $out = [];
        foreach ($columns as $c) {
            $v = $row[$c['key']] ?? null;
            if ($v === null) {
                $out[$c['key']] = null;
                continue;
            }
            $out[$c['key']] = match ($c['type']) {
                'number', 'money', 'percent' => is_numeric($v) ? $v + 0 : null,
                'bool'                       => (bool)(int)$v,
                default                      => (string)$v,
            };
        }
        return $out;
    }

    // ── small helpers ────────────────────────────────────────────────────────

    /** A scalar from the request, as a trimmed string. Arrays become ''. */
    private static function str(mixed $v): string
    {
        return is_scalar($v) ? trim((string)$v) : '';
    }

    private static function isDate(string $value): bool
    {
        return (bool)preg_match('/^\d{4}-\d{2}-\d{2}$/', $value) && strtotime($value) !== false;
    }

    /**
     * The primary key to break ties on, inferred from the catalogue's FROM.
     *
     * Lifted from ListQuery::idColumnFor, which is private there. Duplicating ten
     * lines is the lesser evil against editing a file this change does not own —
     * and the input is a string this codebase wrote, never one a request supplied.
     */
    private static function idColumnFor(string $from): string
    {
        if (preg_match('/\bFROM\s+`?([A-Za-z0-9_]+)`?(?:\s+(?:AS\s+)?([A-Za-z0-9_]+))?/i', $from, $m)) {
            $alias = $m[2] ?? '';
            if ($alias !== '' && !in_array(strtoupper($alias), ['WHERE', 'LEFT', 'INNER', 'JOIN', 'RIGHT', 'ORDER', 'GROUP', 'ON'], true)) {
                return $alias . '.id';
            }
            return $m[1] . '.id';
        }
        return 'id';
    }
}
