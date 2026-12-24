<?php
declare(strict_types=1);

/**
 * MP TV — the report whitelist.
 *
 * This file is the ONLY place a table name, a column, a join or an aggregate
 * expression is written for the report engine. Everything a request may name —
 * a dataset, a column, a filter target, a group-by, a measure — is a KEY into
 * one of the arrays below, and the SQL it resolves to never comes from the
 * request. That is the same discipline ListQuery applies to `sort`, applied to
 * a whole query instead of one clause. See ReportEngine for the enforcement.
 *
 * WHY A CATALOGUE AND NOT A QUERY LANGUAGE. The owner asked for reports that are
 * "highly customizable". The obvious reading is "let them write the query", and
 * that is the reading that ends with a text box wired to a database. A catalogue
 * gives the same freedom for the questions this business actually asks — pick
 * the subject, pick the columns, filter, group, choose the window — while the
 * set of things that can reach MariaDB stays finite and reviewable. There are
 * 15 datasets here. A question none of them can answer is a gap in this file,
 * fixed by adding a field, and that is a code review rather than an incident.
 *
 * EVERY COLUMN NAME BELOW WAS READ OUT OF database/*.sql. Notably:
 *   machines.machine_id is the human CODE; the PK is machines.id
 *   attendance_logs is §3.1 proof-of-visit; hr_attendance is the daily register
 *   recharges.period_due exists since migration 130 and nothing reported on it
 *   purchase_requests uses `id` + `pr_number` (the mptv shape, migration 105)
 *
 * SHAPE OF A DATASET
 *   label / blurb    what the builder shows
 *   module           StaffAccess module key, for the per-dataset permission check
 *   from             the FROM + JOINs, written here and nowhere else
 *   tenant_col       the column the engine binds Database::tenantId() to
 *   date_fields      which columns the date window may apply to
 *   default_date     which of those is used when the caller names none
 *   fields           key => label / sql / type (+ options, group, filter)
 *   measures         key => label / sql / type — only used when grouping
 *   default_columns  a sensible detail view for someone who picks nothing
 *
 * FIELD TYPES drive both the filter UI and the value coercion in the engine:
 *   text  number  money  percent  date  datetime  enum  bool
 */
class ReportCatalog
{
    /** A key is an identifier, never an expression. Enforced, not assumed. */
    private const KEY_PATTERN = '/^[a-z][a-z0-9_]{0,47}$/';

    /** Ticket lifecycle vocabularies are owned by Mptv; never re-spelt here. */
    private static function ticketStatuses(): array   { return Mptv::TICKET_STATUSES; }
    private static function ticketPriorities(): array { return Mptv::TICKET_PRIORITIES; }

    /**
     * The daily-register statuses. Spelt out rather than imported from
     * AdminHrAttendanceController because a helper reaching into a controller
     * for a constant is the wrong direction of dependency; if the two drift the
     * filter offers a value that matches nothing, which is visible and harmless.
     */
    private const HR_STATUSES = ['present', 'absent', 'half_day', 'leave', 'week_off', 'holiday'];

    /**
     * Every dataset, built once per request.
     *
     * Static rather than a const because half the option lists come from Mptv
     * constants and several SQL expressions are long enough that building them
     * inline would make the array unreadable.
     *
     * @return array<string,array<string,mixed>>
     */
    /**
     * Is this table in the current schema?
     *
     * Only consulted for tables young enough that a build can land ahead of
     * their migration. Cached per request: the datasets are built once, but
     * the same table is asked about from more than one place.
     */
    private static function tableExists(string $table): bool
    {
        static $seen = [];
        if (array_key_exists($table, $seen)) return $seen[$table];
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.TABLES
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?',
                [$table]
            );
            return $seen[$table] = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[ReportCatalog] table probe failed for ' . $table . ': ' . $e->getMessage());
            return $seen[$table] = false;
        }
    }

    /** Is this column in the current schema? Same reasoning as tableExists. */
    private static function columnExists(string $table, string $column): bool
    {
        static $seen = [];
        $key = $table . '.' . $column;
        if (array_key_exists($key, $seen)) return $seen[$key];
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                [$table, $column]
            );
            return $seen[$key] = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[ReportCatalog] column probe failed for ' . $key . ': ' . $e->getMessage());
            return $seen[$key] = false;
        }
    }

    /**
     * The four numbers the operator's own page opens with, as report columns.
     *
     * "Boxes with them", "Box adjustments" and "Service calls" were on the
     * detail page and in no report, so the only way to answer "which operators
     * are holding the most units" or "who has open calls" was to open operators
     * one at a time and write the numbers down. A report is where that question
     * belongs, and a column customiser that cannot offer a number the record
     * plainly shows is the customiser being wrong, not the question.
     *
     * Every one of these is a correlated subquery rather than a join, for the
     * reason a join cannot be used here: `machines` has no operator column, the
     * trail runs through the sale, and one operator has many sales, many
     * replacements and many tickets. Joining any of them to the driving table
     * would multiply the operator row and quietly wrong every other column on
     * it — the STB count would go up with the number of tickets raised.
     *
     * Each is added only when its table is in the schema, so a server that has
     * not run the sales or replacement migrations simply does not offer the
     * column instead of failing the whole report module.
     *
     * @param array<string,mixed> $dataset The operators dataset, edited in place.
     */
    private static function attachOperatorHoldings(array &$dataset): void
    {
        /*
         * Which numbered units are with this operator now.
         *
         * Word for word the query AdminOperatorController::unitsHeld() runs for
         * the "Boxes with them" card, so the report and the record cannot
         * disagree about the same operator: a unit is theirs when their most
         * recent non-void sale of it has not been undone, and the unit has not
         * come back to the shelf or been scrapped since.
         */
        if (self::tableExists('mptv_sales') && self::tableExists('mptv_sale_items')) {
            $heldSql = "(SELECT COUNT(*)
                           FROM mptv_sale_items li
                           JOIN mptv_sales s ON s.id = li.sale_id AND s.tenant_id = o.tenant_id
                           JOIN machines   m ON m.id = li.unit_id AND m.tenant_id = s.tenant_id
                          WHERE s.operator_id = o.id
                            AND s.status <> 'void'" . Mptv::activeSaleLine('li') . "
                            AND li.unit_id IS NOT NULL
                            AND m.status IN ('issued', 'active')
                            AND s.id = (SELECT MAX(s2.id)
                                          FROM mptv_sale_items li2
                                          JOIN mptv_sales s2 ON s2.id = li2.sale_id
                                         WHERE li2.unit_id = li.unit_id AND s2.status <> 'void'" . Mptv::activeSaleLine('li2') . "))";

            $dataset['fields']['boxes_held'] = [
                'label' => 'Boxes with them',
                'sql'   => $heldSql,
                'type'  => 'number',
                // Not groupable: grouping operators by how many boxes they hold
                // makes a bucket per number, which is a histogram nobody asked
                // for. Filtering and sorting on it are the useful operations.
                'group' => false,
            ];
            $dataset['measures']['boxes_held_total'] = [
                'label' => 'Boxes with them',
                'sql'   => 'SUM(' . $heldSql . ')',
                'type'  => 'number',
            ];
        }

        /* The box-adjustment register — swaps and cash settlements. */
        if (self::tableExists('mptv_box_replacements')) {
            $repl = static fn (string $where): string =>
                "(SELECT COUNT(*) FROM mptv_box_replacements r
                    WHERE r.operator_id = o.id AND r.tenant_id = o.tenant_id" . $where . ')';

            $dataset['fields']['box_adjustments'] = [
                'label' => 'Box adjustments', 'sql' => $repl(''), 'type' => 'number', 'group' => false,
            ];
            $dataset['fields']['box_swaps'] = [
                'label' => 'Box swaps', 'sql' => $repl(" AND r.mode = 'swap'"), 'type' => 'number', 'group' => false,
            ];
            $dataset['fields']['box_cash_adjustments'] = [
                'label' => 'Cash adjustments', 'sql' => $repl(" AND r.mode = 'cash'"), 'type' => 'number', 'group' => false,
            ];
            // COALESCE, because SUM over no rows is NULL and an operator who has
            // never had an adjustment has settled zero rupees, not an unknown
            // amount — a blank cell in a money column reads as missing data.
            $dataset['fields']['box_cash_total'] = [
                'label' => 'Cash adjusted',
                'sql'   => "(SELECT COALESCE(SUM(r.cash_amount), 0) FROM mptv_box_replacements r
                              WHERE r.operator_id = o.id AND r.tenant_id = o.tenant_id AND r.mode = 'cash')",
                'type'  => 'money',
                'group' => false,
            ];
            $dataset['fields']['last_box_adjustment'] = [
                'label' => 'Last adjustment',
                'sql'   => '(SELECT MAX(r.replaced_on) FROM mptv_box_replacements r
                              WHERE r.operator_id = o.id AND r.tenant_id = o.tenant_id)',
                'type'  => 'date',
                'group' => false,
            ];
            $dataset['measures']['box_adjustments_total'] = [
                'label' => 'Box adjustments', 'sql' => 'SUM(' . $repl('') . ')', 'type' => 'number',
            ];
        }

        /*
         * Service history.
         *
         * Open is the remainder rather than its own count, the same way
         * AdminOperatorController::serviceStats() derives it, so the parts can
         * never fail to add up to the whole.
         */
        $calls = static fn (string $where): string =>
            "(SELECT COUNT(*) FROM tickets t
                WHERE t.tenant_id = o.tenant_id AND t.operator_id = o.id" . $where . ')';

        $dataset['fields']['service_calls'] = [
            'label' => 'Service calls', 'sql' => $calls(''), 'type' => 'number', 'group' => false,
        ];
        $dataset['fields']['service_calls_open'] = [
            'label' => 'Open calls',
            'sql'   => $calls(" AND t.status NOT IN ('resolved', 'closed')"),
            'type'  => 'number',
            'group' => false,
        ];
        $dataset['fields']['service_calls_resolved'] = [
            'label' => 'Resolved calls',
            'sql'   => $calls(" AND t.status IN ('resolved', 'closed')"),
            'type'  => 'number',
            'group' => false,
        ];
        $dataset['fields']['last_service_call'] = [
            'label' => 'Last call raised',
            'sql'   => '(SELECT MAX(t.created_at) FROM tickets t
                          WHERE t.tenant_id = o.tenant_id AND t.operator_id = o.id)',
            'type'  => 'datetime',
            'group' => false,
        ];
        $dataset['measures']['service_calls_total'] = [
            'label' => 'Service calls', 'sql' => 'SUM(' . $calls('') . ')', 'type' => 'number',
        ];
        $dataset['measures']['service_calls_open_total'] = [
            'label' => 'Open calls',
            'sql'   => 'SUM(' . $calls(" AND t.status NOT IN ('resolved', 'closed')") . ')',
            'type'  => 'number',
        ];
    }

    public static function datasets(): array
    {
        static $cache = null;
        if ($cache !== null) {
            return $cache;
        }

        $ds = [];

        // ─────────────────────────────────────────────────────────────────────
        // TICKETS — the fault lifecycle. The single most reported-on subject in
        // any MSO: every truck roll, every SLA breach and every churn signal
        // starts as a ticket.
        // ─────────────────────────────────────────────────────────────────────
        $ds['tickets'] = [
            'label'  => 'Tickets',
            'module' => 'tickets',
            'blurb'  => 'Faults and complaints — SLA, escalation, turnaround and truck rolls.',
            'from'   => 'FROM tickets t
                         LEFT JOIN customers c ON c.id = t.customer_id          AND c.tenant_id = t.tenant_id
                         LEFT JOIN operators o ON o.id = t.operator_id          AND o.tenant_id = t.tenant_id
                         LEFT JOIN hubs      h ON h.id = t.hub_id               AND h.tenant_id = t.tenant_id
                         LEFT JOIN employees e ON e.id = t.assigned_employee_id AND e.tenant_id = t.tenant_id
                         LEFT JOIN machines  m ON m.id = t.machine_id           AND m.tenant_id = t.tenant_id',
            'tenant_col'   => 't.tenant_id',
            'date_fields'  => [
                'created_at'  => ['label' => 'Raised on',   'sql' => 't.created_at'],
                'resolved_at' => ['label' => 'Resolved on', 'sql' => 't.resolved_at'],
                'closed_at'   => ['label' => 'Closed on',   'sql' => 't.closed_at'],
                'assigned_at' => ['label' => 'Assigned on', 'sql' => 't.assigned_at'],
            ],
            'default_date'    => 'created_at',
            'default_columns' => ['ticket_number', 'title', 'customer_name', 'hub_name', 'technician', 'status', 'priority', 'created_at'],
            'fields' => [
                'ticket_number'   => ['label' => 'Ticket #',     'sql' => 't.ticket_number',   'type' => 'text'],
                'title'           => ['label' => 'Title',        'sql' => 't.title',           'type' => 'text', 'group' => false],
                'customer_name'   => ['label' => 'Customer',     'sql' => 'c.name',            'type' => 'text'],
                'customer_code'   => ['label' => 'Customer code','sql' => 'c.customer_code',   'type' => 'text'],
                'customer_area'   => ['label' => 'Customer area','sql' => 'c.area',            'type' => 'text'],
                'customer_type'   => ['label' => 'Customer type','sql' => 'c.customer_type',   'type' => 'text'],
                'line_type'       => ['label' => 'Line type',    'sql' => 'c.line_type',       'type' => 'enum', 'options' => Mptv::LINE_TYPES],
                'operator_name'   => ['label' => 'Operator',     'sql' => 'o.name',            'type' => 'text'],
                'hub_name'        => ['label' => 'Hub',          'sql' => 'h.name',            'type' => 'text'],
                'hub_area'        => ['label' => 'Hub area',     'sql' => 'h.area',            'type' => 'text'],
                'hub_district'    => ['label' => 'District',     'sql' => 'h.district',        'type' => 'text'],
                'technician'      => ['label' => 'Assigned to',  'sql' => 'e.name',            'type' => 'text'],
                'technician_role' => ['label' => 'Assignee role','sql' => 'e.staff_role',      'type' => 'enum', 'options' => StaffRole::allKeys()],
                'machine_code'    => ['label' => 'Asset',        'sql' => 'm.machine_id',      'type' => 'text'],
                'status'          => ['label' => 'Status',       'sql' => 't.status',          'type' => 'enum', 'options' => self::ticketStatuses()],
                'priority'        => ['label' => 'Priority',     'sql' => 't.priority',        'type' => 'enum', 'options' => self::ticketPriorities()],
                'resolution_type' => ['label' => 'Fixed',        'sql' => 't.resolution_type', 'type' => 'enum', 'options' => Mptv::RESOLUTION_TYPES],
                'subject_type'    => ['label' => 'About',        'sql' => 't.subject_type',    'type' => 'enum', 'options' => Mptv::TICKET_SUBJECTS],
                'raised_by'       => ['label' => 'Raised by',    'sql' => 't.raised_by',       'type' => 'enum', 'options' => Mptv::RAISED_BY],
                'line_category'   => ['label' => 'Line at fault','sql' => 't.line_category',   'type' => 'enum', 'options' => Mptv::LINE_CATEGORIES],
                'defect_category' => ['label' => 'Defect',       'sql' => 't.defect_category', 'type' => 'text'],
                'escalation_level'=> ['label' => 'Escalation',   'sql' => 't.escalation_level','type' => 'number'],
                'self_assigned'   => ['label' => 'Self assigned','sql' => 't.self_assigned',   'type' => 'bool'],

                // A ticket with a parent is a job that came back. That is the
                // closest thing MP TV records to a failed first-time fix, which
                // is the field-service metric this whole dataset exists to feed.
                'is_repeat'       => ['label' => 'Repeat visit', 'sql' => 'CASE WHEN t.parent_ticket_id IS NULL THEN 0 ELSE 1 END', 'type' => 'bool'],

                'created_at'      => ['label' => 'Raised at',    'sql' => 't.created_at',          'type' => 'datetime', 'group' => false],
                'first_viewed_at' => ['label' => 'First viewed', 'sql' => 't.first_viewed_at',     'type' => 'datetime', 'group' => false],
                'accepted_at'     => ['label' => 'Accepted at',  'sql' => 't.accepted_at',         'type' => 'datetime', 'group' => false],
                'followup_started_at' => ['label' => 'Follow-up started', 'sql' => 't.followup_started_at', 'type' => 'datetime', 'group' => false],
                'assigned_at'     => ['label' => 'Assigned at',  'sql' => 't.assigned_at',         'type' => 'datetime', 'group' => false],
                'resolved_at'     => ['label' => 'Resolved at',  'sql' => 't.resolved_at',         'type' => 'datetime', 'group' => false],
                'closed_at'       => ['label' => 'Closed at',    'sql' => 't.closed_at',           'type' => 'datetime', 'group' => false],

                'age_hours'       => ['label' => 'Age (h)',      'sql' => 'ROUND(TIMESTAMPDIFF(MINUTE, t.created_at, COALESCE(t.resolved_at, NOW())) / 60, 1)', 'type' => 'number', 'group' => false],
                'response_minutes'=> ['label' => 'Time to first view (min)', 'sql' => 'TIMESTAMPDIFF(MINUTE, t.created_at, t.first_viewed_at)', 'type' => 'number', 'group' => false],
                'accept_minutes'  => ['label' => 'Time to accept (min)',     'sql' => 'TIMESTAMPDIFF(MINUTE, t.assigned_at, t.accepted_at)',    'type' => 'number', 'group' => false],
                'resolution_hours'=> ['label' => 'Time to fix (h)',          'sql' => 'ROUND(TIMESTAMPDIFF(MINUTE, t.created_at, t.resolved_at) / 60, 1)', 'type' => 'number', 'group' => false],

                // Buckets are prefixed with a digit so ORDER BY puts them in the
                // order a person reads them. An ageing report sorted
                // alphabetically — "0-4 h, 1-3 days, 4-24 h" — is a table people
                // stop trusting on sight.
                'age_bucket' => [
                    'label' => 'Age band',
                    'type'  => 'text',
                    'sql'   => "CASE
                                  WHEN t.status IN ('resolved','closed')                     THEN '5 Closed'
                                  WHEN TIMESTAMPDIFF(HOUR, t.created_at, NOW()) < 4          THEN '0 Under 4h'
                                  WHEN TIMESTAMPDIFF(HOUR, t.created_at, NOW()) < 24         THEN '1 4-24h'
                                  WHEN TIMESTAMPDIFF(HOUR, t.created_at, NOW()) < 72         THEN '2 1-3 days'
                                  WHEN TIMESTAMPDIFF(HOUR, t.created_at, NOW()) < 168        THEN '3 3-7 days'
                                  ELSE '4 Over a week' END",
                ],

                // §2.5 in one column. Timer 1 stops at first_viewed_at, timer 2
                // at followup_started_at, and escalation_level is the record of
                // a timer having fired. Reading them together is what a manager
                // actually wants: not "which timer", but "is this one late".
                'sla_state' => [
                    'label' => 'SLA state',
                    'type'  => 'text',
                    'sql'   => "CASE
                                  WHEN t.escalation_level >= 2                THEN '4 Escalated L2'
                                  WHEN t.escalation_level = 1                 THEN '3 Escalated L1'
                                  WHEN t.status IN ('resolved','closed')      THEN '0 Done'
                                  WHEN t.first_viewed_at IS NULL              THEN '2 Not viewed'
                                  WHEN t.followup_started_at IS NULL          THEN '2 No follow-up'
                                  ELSE '1 In progress' END",
                ],
                'assignment_state' => [
                    'label' => 'Assignment',
                    'type'  => 'text',
                    'sql'   => "CASE
                                  WHEN t.assigned_employee_id IS NULL THEN 'Unassigned'
                                  WHEN t.accepted_at IS NULL          THEN 'Not accepted'
                                  ELSE 'Accepted' END",
                ],

                'month'       => ['label' => 'Month',        'sql' => "DATE_FORMAT(t.created_at, '%Y-%m')", 'type' => 'text'],
                'day'         => ['label' => 'Day',          'sql' => 'DATE(t.created_at)',                 'type' => 'date'],
                'weekday'     => ['label' => 'Weekday',      'sql' => 'DAYNAME(t.created_at)',              'type' => 'text'],
                // Call volume by hour is what tells the Help Desk when to be
                // staffed. Nothing else in the app can answer it.
                'raised_hour' => ['label' => 'Hour raised',  'sql' => 'HOUR(t.created_at)',                 'type' => 'number'],
            ],
            'measures' => [
                'count'               => ['label' => 'Tickets',            'sql' => 'COUNT(*)',                                                                        'type' => 'number'],
                'resolved'            => ['label' => 'Resolved',           'sql' => "SUM(CASE WHEN t.status IN ('resolved','closed') THEN 1 ELSE 0 END)",              'type' => 'number'],
                'still_open'          => ['label' => 'Still open',         'sql' => "SUM(CASE WHEN t.status NOT IN ('resolved','closed') THEN 1 ELSE 0 END)",          'type' => 'number'],
                'unassigned'          => ['label' => 'Unassigned',         'sql' => 'SUM(CASE WHEN t.assigned_employee_id IS NULL THEN 1 ELSE 0 END)',                 'type' => 'number'],
                'not_viewed'          => ['label' => 'Never viewed',       'sql' => 'SUM(CASE WHEN t.first_viewed_at IS NULL THEN 1 ELSE 0 END)',                      'type' => 'number'],
                'in_person'           => ['label' => 'Truck rolls',        'sql' => "SUM(CASE WHEN t.resolution_type = 'in_person' THEN 1 ELSE 0 END)",                'type' => 'number'],
                'remote'              => ['label' => 'Fixed remotely',     'sql' => "SUM(CASE WHEN t.resolution_type = 'remote' THEN 1 ELSE 0 END)",                   'type' => 'number'],
                'truck_roll_pct'      => ['label' => 'Truck roll %',       'sql' => "ROUND(100 * SUM(CASE WHEN t.resolution_type = 'in_person' THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 1)", 'type' => 'percent'],
                'resolution_rate'     => ['label' => 'Resolved %',         'sql' => "ROUND(100 * SUM(CASE WHEN t.status IN ('resolved','closed') THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 1)", 'type' => 'percent'],
                'escalated'           => ['label' => 'Escalated',          'sql' => 'SUM(CASE WHEN t.escalation_level > 0 THEN 1 ELSE 0 END)',                         'type' => 'number'],
                'escalation_rate'     => ['label' => 'Escalation %',       'sql' => 'ROUND(100 * SUM(CASE WHEN t.escalation_level > 0 THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 1)', 'type' => 'percent'],
                'repeats'             => ['label' => 'Repeat visits',      'sql' => 'SUM(CASE WHEN t.parent_ticket_id IS NULL THEN 0 ELSE 1 END)',                     'type' => 'number'],
                'repeat_rate'         => ['label' => 'Repeat %',           'sql' => 'ROUND(100 * SUM(CASE WHEN t.parent_ticket_id IS NULL THEN 0 ELSE 1 END) / NULLIF(COUNT(*), 0), 1)', 'type' => 'percent'],
                'avg_resolution_hours'=> ['label' => 'Avg fix (h)',        'sql' => 'ROUND(AVG(CASE WHEN t.resolved_at IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, t.created_at, t.resolved_at) END) / 60, 2)', 'type' => 'number'],
                'max_resolution_hours'=> ['label' => 'Worst fix (h)',      'sql' => 'ROUND(MAX(CASE WHEN t.resolved_at IS NOT NULL THEN TIMESTAMPDIFF(MINUTE, t.created_at, t.resolved_at) END) / 60, 1)', 'type' => 'number'],
                // v2 §2.6 — a ticket raised outside the raising window is
                // accepted but must not count against response time. CASE, not
                // a WHERE: excluding the rows entirely would also drop them
                // from the counts beside this, and they are real tickets.
                'avg_response_minutes'=> ['label' => 'Avg first view (min)','sql' => 'ROUND(AVG(CASE WHEN t.within_window = 1 THEN TIMESTAMPDIFF(MINUTE, t.created_at, t.first_viewed_at) END))', 'type' => 'number'],
                'avg_accept_minutes'  => ['label' => 'Avg accept (min)',   'sql' => 'ROUND(AVG(TIMESTAMPDIFF(MINUTE, t.assigned_at, t.accepted_at)))',                 'type' => 'number'],
                'customers_affected'  => ['label' => 'Customers affected', 'sql' => 'COUNT(DISTINCT t.customer_id)',                                                   'type' => 'number'],
                'technicians'         => ['label' => 'Technicians used',   'sql' => 'COUNT(DISTINCT t.assigned_employee_id)',                                          'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // CUSTOMERS — the subscriber base. ARPU, tenure, churn and the billing
        // cycle all live on this row.
        // ─────────────────────────────────────────────────────────────────────
        // A direct customer no longer stores their own billing period — it moved to
        // `recharges` (migrations 128/130 dropped period_start/period_due from the
        // customer master). Their outstanding due date is the OLDEST unpaid
        // recharge's period_due; NULL when nothing is outstanding, which DATEDIFF
        // then reads through as "not overdue". Written once here, reused by the
        // three columns below that used to read the removed c.period_due.
        $custDue = "(SELECT r.period_due FROM recharges r
                       WHERE r.customer_id = c.id AND r.tenant_id = c.tenant_id
                         AND r.status <> 'paid' AND r.period_due IS NOT NULL
                       ORDER BY r.period_due ASC LIMIT 1)";
        $ds['customers'] = [
            'label'  => 'Customers',
            'module' => 'customers',
            'blurb'  => 'The direct subscriber base — ARPU, tenure, billing cycle and status.',
            'from'   => 'FROM customers c
                         LEFT JOIN hubs      h ON h.id = c.hub_id      AND h.tenant_id = c.tenant_id
                         /* No operators join: migration 116 severed operators from
                            customers, so customers.operator_id does not exist. Joining
                            on it made every customer report a 500. */',
            'tenant_col'  => 'c.tenant_id',
            'date_fields' => [
                'connection_date' => ['label' => 'Connected on', 'sql' => 'c.connection_date'],
                'created_at'      => ['label' => 'Added on',     'sql' => 'c.created_at'],
            ],
            'default_date'    => 'connection_date',
            'default_columns' => ['customer_code', 'name', 'phone', 'area', 'hub_name', 'status', 'recharge_amount', 'connection_date'],
            'fields' => [
                'customer_code'     => ['label' => 'Code',          'sql' => 'c.customer_code',     'type' => 'text'],
                'name'              => ['label' => 'Customer',      'sql' => 'c.name',              'type' => 'text'],
                'phone'             => ['label' => 'Phone',         'sql' => 'c.phone',             'type' => 'text', 'group' => false],
                'email'             => ['label' => 'Email',         'sql' => 'c.email',             'type' => 'text', 'group' => false],
                'code'              => ['label' => 'Internal code', 'sql' => 'c.code',              'type' => 'text'],
                'area'              => ['label' => 'Area',          'sql' => 'c.area',              'type' => 'text'],
                'city'              => ['label' => 'City',          'sql' => 'c.city',              'type' => 'text'],
                'district'          => ['label' => 'District',      'sql' => 'c.district',          'type' => 'text'],
                'state'             => ['label' => 'State',         'sql' => 'c.state',             'type' => 'text'],
                'pincode'           => ['label' => 'Pincode',       'sql' => 'c.pincode',           'type' => 'text'],
                'hub_name'          => ['label' => 'Hub',           'sql' => 'h.name',              'type' => 'text'],
                'customer_type'     => ['label' => 'Type',          'sql' => 'c.customer_type',     'type' => 'text'],
                'customer_sub_type' => ['label' => 'Sub type',      'sql' => 'c.customer_sub_type', 'type' => 'text'],
                'line_type'         => ['label' => 'Line',          'sql' => 'c.line_type',         'type' => 'enum', 'options' => Mptv::LINE_TYPES],
                'is_cctv'           => ['label' => 'CCTV',          'sql' => 'c.is_cctv',           'type' => 'bool'],
                'status'            => ['label' => 'Status',        'sql' => 'c.status',            'type' => 'enum', 'options' => ['active', 'inactive']],
                'connection_date'   => ['label' => 'Connected',     'sql' => 'c.connection_date',   'type' => 'date', 'group' => false],
                'billing_cycle'     => ['label' => 'Billing cycle', 'sql' => 'c.billing_cycle',     'type' => 'enum', 'options' => Mptv::BILLING_CYCLES],
                'billing_day'       => ['label' => 'Billing day',   'sql' => 'c.billing_day',       'type' => 'number'],
                'recharge_amount'   => ['label' => 'Monthly amount','sql' => 'c.recharge_amount',   'type' => 'money', 'group' => false],
                'period_due'        => ['label' => 'Payment due',   'sql' => $custDue, 'type' => 'date', 'group' => false],
                'created_at'        => ['label' => 'Added',         'sql' => 'c.created_at',        'type' => 'datetime', 'group' => false],

                'tenure_months'     => ['label' => 'Tenure (months)', 'sql' => 'TIMESTAMPDIFF(MONTH, c.connection_date, CURDATE())', 'type' => 'number', 'group' => false],
                'connection_month'  => ['label' => 'Connected in',    'sql' => "DATE_FORMAT(c.connection_date, '%Y-%m')",            'type' => 'text'],
                'days_overdue'      => ['label' => 'Days overdue',    'sql' => "GREATEST(0, DATEDIFF(CURDATE(), $custDue))", 'type' => 'number', 'group' => false],
                'tenure_band' => [
                    'label' => 'Tenure band',
                    'type'  => 'text',
                    'sql'   => "CASE
                                  WHEN c.connection_date IS NULL                                   THEN '9 Unknown'
                                  WHEN TIMESTAMPDIFF(MONTH, c.connection_date, CURDATE()) < 3      THEN '0 Under 3 months'
                                  WHEN TIMESTAMPDIFF(MONTH, c.connection_date, CURDATE()) < 12     THEN '1 3-12 months'
                                  WHEN TIMESTAMPDIFF(MONTH, c.connection_date, CURDATE()) < 36     THEN '2 1-3 years'
                                  ELSE '3 Over 3 years' END",
                ],
            ],
            'measures' => [
                'count'             => ['label' => 'Customers',      'sql' => 'COUNT(*)',                                                             'type' => 'number'],
                'active'            => ['label' => 'Active',         'sql' => "SUM(CASE WHEN c.status = 'active' THEN 1 ELSE 0 END)",                 'type' => 'number'],
                'inactive'          => ['label' => 'Inactive',       'sql' => "SUM(CASE WHEN c.status <> 'active' THEN 1 ELSE 0 END)",                'type' => 'number'],
                'active_rate'       => ['label' => 'Active %',       'sql' => "ROUND(100 * SUM(CASE WHEN c.status = 'active' THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 1)", 'type' => 'percent'],
                // ARPU is the standard ISP revenue metric. NULLIF keeps a base of
                // customers whose amount has never been set from dragging the
                // average to zero and making the whole column a lie.
                'arpu'              => ['label' => 'ARPU',           'sql' => 'ROUND(AVG(NULLIF(c.recharge_amount, 0)), 2)',                          'type' => 'money'],
                'monthly_billing'   => ['label' => 'Monthly billing','sql' => "ROUND(SUM(CASE WHEN c.status = 'active' THEN c.recharge_amount ELSE 0 END), 2)", 'type' => 'money'],
                'cctv'              => ['label' => 'CCTV lines',     'sql' => 'SUM(CASE WHEN c.is_cctv = 1 THEN 1 ELSE 0 END)',                       'type' => 'number'],
                'avg_tenure_months' => ['label' => 'Avg tenure (m)', 'sql' => 'ROUND(AVG(TIMESTAMPDIFF(MONTH, c.connection_date, CURDATE())), 1)',    'type' => 'number'],
                'overdue_count'     => ['label' => 'Past due',       'sql' => "SUM(CASE WHEN $custDue < CURDATE() THEN 1 ELSE 0 END)", 'type' => 'number'],
                'areas'             => ['label' => 'Areas',          'sql' => 'COUNT(DISTINCT c.area)',                                               'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // OPERATORS — the LCO network. MP TV's own clients; their STB and
        // internet counts are the size of the network MP TV feeds.
        // ─────────────────────────────────────────────────────────────────────
        $ds['operators'] = [
            'label'  => 'Operators',
            'module' => 'operators',
            'blurb'  => 'Local cable operators — network size, coverage and who services them.',
            'from'   => 'FROM operators o
                         LEFT JOIN hubs      h ON h.id = o.hub_id              AND h.tenant_id = o.tenant_id
                         LEFT JOIN employees e ON e.id = o.service_incharge_id AND e.tenant_id = o.tenant_id',
            'tenant_col'  => 'o.tenant_id',
            'date_fields' => [
                'created_at' => ['label' => 'Added on', 'sql' => 'o.created_at'],
            ],
            'default_date'    => 'created_at',
            'default_columns' => ['operator_code', 'name', 'area', 'taluk', 'hub_name', 'status', 'stb_count', 'internet_count'],
            'fields' => [
                'operator_code'   => ['label' => 'Code',            'sql' => 'o.operator_code',  'type' => 'text'],
                'name'            => ['label' => 'Operator',        'sql' => 'o.name',           'type' => 'text'],
                'code'            => ['label' => 'TCCL ID',         'sql' => 'o.code',           'type' => 'text'],
                'network_name'    => ['label' => 'Network',         'sql' => 'o.network_name',   'type' => 'text'],
                'tcoa_id'         => ['label' => 'TCOA ID',         'sql' => 'o.tcoa_id',        'type' => 'text'],
                'tic_id'          => ['label' => 'TIC ID',          'sql' => 'o.tic_id',         'type' => 'text'],
                'railwire_id'     => ['label' => 'Railwire ID',     'sql' => 'o.railwire_id',    'type' => 'text'],
                'bsnl_id'         => ['label' => 'BSNL ID',         'sql' => 'o.bsnl_id',        'type' => 'text'],
                'contact_person'  => ['label' => 'Contact',         'sql' => 'o.contact_person', 'type' => 'text', 'group' => false],
                'phone'           => ['label' => 'Phone',           'sql' => 'o.phone',          'type' => 'text', 'group' => false],
                'email'           => ['label' => 'Email',           'sql' => 'o.email',          'type' => 'text', 'group' => false],
                'area'            => ['label' => 'Area',            'sql' => 'o.area',           'type' => 'text'],
                'taluk'           => ['label' => 'Taluk',           'sql' => 'o.taluk',          'type' => 'text'],
                'hub_name'        => ['label' => 'Hub',             'sql' => 'h.name',           'type' => 'text'],
                // 'Hub district', not 'District' - the operator carries a
                // district of its own, and two columns both headed District
                // would be a coin toss as to which one a report came back with.
                'hub_district'    => ['label' => 'Hub district',    'sql' => 'h.district',       'type' => 'text'],
                'service_incharge'=> ['label' => 'Service incharge','sql' => 'e.name',           'type' => 'text'],
                'status'          => ['label' => 'Status',          'sql' => 'o.status',         'type' => 'enum', 'options' => ['active', 'inactive']],

                // -- The address, as the record holds it --------------------
                'address'         => ['label' => 'Address',         'sql' => 'o.address',        'type' => 'text', 'group' => false],
                'city'            => ['label' => 'City',            'sql' => 'o.city',           'type' => 'text'],
                'district'        => ['label' => 'District',        'sql' => 'o.district',       'type' => 'text'],
                'state'           => ['label' => 'State',           'sql' => 'o.state',          'type' => 'text'],
                'pincode'         => ['label' => 'Pincode',         'sql' => 'o.pincode',        'type' => 'text'],
                'latitude'        => ['label' => 'Latitude',        'sql' => 'o.latitude',       'type' => 'number', 'group' => false],
                'longitude'       => ['label' => 'Longitude',       'sql' => 'o.longitude',      'type' => 'number', 'group' => false],

                // -- Connection counts and dates: the detail page's own
                //    "Connection counts & dates" panel, column for column ---
                'stb_count'       => ['label' => 'STBs',            'sql' => 'o.stb_count',      'type' => 'number', 'group' => false],
                'setup_box_count' => ['label' => 'Setup boxes',     'sql' => 'o.setup_box_count','type' => 'number', 'group' => false],
                'internet_count'  => ['label' => 'Internet lines',  'sql' => 'o.internet_count', 'type' => 'number', 'group' => false],
                'railwire_count'  => ['label' => 'RailWire lines',  'sql' => 'o.railwire_count', 'type' => 'number', 'group' => false],
                'olt_count'       => ['label' => 'OLTs',            'sql' => 'o.olt_count',      'type' => 'number', 'group' => false],
                'activated_count' => ['label' => 'Activated',       'sql' => 'o.activated_count','type' => 'number', 'group' => false],
                'deactivated_count' => ['label' => 'Deactivated',   'sql' => 'o.deactivated_count', 'type' => 'number', 'group' => false],
                'line_provider'   => ['label' => 'Line provider',   'sql' => 'o.line_provider',  'type' => 'text'],
                'activation_date'   => ['label' => 'Activated on',   'sql' => 'o.activation_date',   'type' => 'date', 'group' => false],
                'deactivation_date' => ['label' => 'Deactivated on', 'sql' => 'o.deactivation_date', 'type' => 'date', 'group' => false],
                'service_date'      => ['label' => 'Service date',   'sql' => 'o.service_date',      'type' => 'date', 'group' => false],

                // -- KYC ---------------------------------------------------
                // PAN, date of birth and blood group are drawn in full on the
                // operator's own KYC card, so a report hands the same reader
                // nothing the record was not already showing them.
                //
                // Aadhaar is left out, as it is on employees. Bulk export is
                // a different act from reading one record on screen, and no
                // report question anybody has asked needs it.
                'pan_no'          => ['label' => 'PAN',             'sql' => 'o.pan_no',         'type' => 'text', 'group' => false],
                'gstin'           => ['label' => 'GSTIN',           'sql' => 'o.gstin',          'type' => 'text', 'group' => false],
                'date_of_birth'   => ['label' => 'Date of birth',   'sql' => 'o.date_of_birth',  'type' => 'date', 'group' => false],
                'blood_group'     => ['label' => 'Blood group',     'sql' => 'o.blood_group',    'type' => 'text'],
                'notes'           => ['label' => 'Notes',           'sql' => 'o.notes',          'type' => 'text', 'group' => false],
                'updated_at'      => ['label' => 'Last updated',    'sql' => 'o.updated_at',     'type' => 'datetime', 'group' => false],
                'subscriber_base' => ['label' => 'Total lines',     'sql' => 'o.stb_count + o.internet_count', 'type' => 'number', 'group' => false],
                'pon_amount'      => ['label' => 'PON amount',      'sql' => 'o.pon_amount',     'type' => 'money',  'group' => false],
                'created_at'      => ['label' => 'Added',           'sql' => 'o.created_at',     'type' => 'datetime', 'group' => false],
                'joined_month'    => ['label' => 'Joined in',       'sql' => "DATE_FORMAT(o.created_at, '%Y-%m')", 'type' => 'text'],
                'size_band' => [
                    'label' => 'Size band',
                    'type'  => 'text',
                    'sql'   => "CASE
                                  WHEN (o.stb_count + o.internet_count) = 0    THEN '9 Not recorded'
                                  WHEN (o.stb_count + o.internet_count) < 100  THEN '0 Under 100'
                                  WHEN (o.stb_count + o.internet_count) < 500  THEN '1 100-499'
                                  WHEN (o.stb_count + o.internet_count) < 1000 THEN '2 500-999'
                                  ELSE '3 1000+' END",
                ],
            ],
            'measures' => [
                'count'          => ['label' => 'Operators',       'sql' => 'COUNT(*)',                                              'type' => 'number'],
                'active'         => ['label' => 'Active',          'sql' => "SUM(CASE WHEN o.status = 'active' THEN 1 ELSE 0 END)",  'type' => 'number'],
                'inactive'       => ['label' => 'Inactive',        'sql' => "SUM(CASE WHEN o.status <> 'active' THEN 1 ELSE 0 END)", 'type' => 'number'],
                'stb_total'      => ['label' => 'STBs',            'sql' => 'SUM(o.stb_count)',                                      'type' => 'number'],
                'internet_total' => ['label' => 'Internet lines',  'sql' => 'SUM(o.internet_count)',                                 'type' => 'number'],
                'lines_total'    => ['label' => 'Total lines',     'sql' => 'SUM(o.stb_count + o.internet_count)',                   'type' => 'number'],
                'avg_lines'      => ['label' => 'Avg lines',       'sql' => 'ROUND(AVG(o.stb_count + o.internet_count), 1)',         'type' => 'number'],
                'pon_total'      => ['label' => 'PON amount',      'sql' => 'ROUND(SUM(o.pon_amount), 2)',                           'type' => 'money'],
                'hubs'           => ['label' => 'Hubs used',       'sql' => 'COUNT(DISTINCT o.hub_id)',                              'type' => 'number'],
                'setup_box_total'   => ['label' => 'Setup boxes',   'sql' => 'SUM(o.setup_box_count)',   'type' => 'number'],
                'railwire_total'    => ['label' => 'RailWire lines','sql' => 'SUM(o.railwire_count)',    'type' => 'number'],
                'olt_total'         => ['label' => 'OLTs',          'sql' => 'SUM(o.olt_count)',         'type' => 'number'],
                'activated_total'   => ['label' => 'Activated',     'sql' => 'SUM(o.activated_count)',   'type' => 'number'],
                'deactivated_total' => ['label' => 'Deactivated',   'sql' => 'SUM(o.deactivated_count)', 'type' => 'number'],
            ],
        ];

        // What the operator HOLDS and what has been DONE for them. Kept in
        // its own method because every one of those answers is a correlated
        // subquery over a table that may not exist yet on a given server.
        self::attachOperatorHoldings($ds['operators']);

        // ─────────────────────────────────────────────────────────────────────
        // OPERATORS BY MONTH — one row per operator per month.
        //
        // WHY THIS IS A DATASET AND NOT A COLUMN ON `operators`.
        // An operator is a master record, not an event, so there is no month on
        // it to group by. "Month-wise, per operator" is really two questions:
        //
        //   how the operator BASE moved — who was live at the end of each month,
        //        who was added, activated or deactivated. Read from created_at
        //        and the activation/deactivation dates of migration 143.
        //   what HAPPENED with each operator — the tickets, box sales, swaps and
        //        ledger movement, each of which carries a date of its own.
        //
        // Both need the same thing: a row for an operator in a month whether or
        // not anything happened in it. That is the month spine below — 72 months
        // back from the current one, joined to each operator from the month they
        // first existed, so an operator added in June has no May row to explain.
        // Everything else hangs off the (operator, month) pair.
        //
        // WHAT IS NOT HISTORICAL, and it matters: stb_count, setup_box_count,
        // internet_count and the per-provider breakdown are the figures on the
        // operator record TODAY. Nothing in this schema versions them, so they
        // are labelled "(now)" rather than quietly implying that August's row
        // holds August's line count. The same is true of area, taluk and hub.
        //
        // RECHARGES ARE DELIBERATELY ABSENT. Migration 128 dropped
        // recharges.operator_id and recharges.payer_type — MP TV bills direct
        // customers only — so there is no operator recharge left to report, and
        // reconstructing one from the customer side would be a number nobody
        // could reconcile. What an operator owes lives in mptv_operator_ledger,
        // and that is what `charged` / `settled` / `closing_due` read.
        //
        // GRAIN WARNING for whoever adds a measure here: a total taken over
        // several months counts an operator once PER MONTH. Every measure below
        // is either a per-month event count, money that belongs to that month,
        // a flag that is true at most once per operator per month, or an average.
        // COUNT(DISTINCT o.id) is the only honest way to count operators.
        // ─────────────────────────────────────────────────────────────────────

        // Was this operator live at the end of this month? Two dates, not the
        // `status` switch: migration 143 kept the record of what happened
        // separate from the flag somebody flips by hand, and only the dates can
        // answer a question about a month that has already gone.
        $opLive = "CASE WHEN COALESCE(o.activation_date, DATE(o.created_at)) <= LAST_DAY(mm.month_start)
                         AND (o.deactivation_date IS NULL OR o.deactivation_date > LAST_DAY(mm.month_start))
                        THEN 1 ELSE 0 END";

        // What the operator owed at the end of this month. Signed as migration
        // 148 defines it — positive means the operator owes MP TV — and never
        // wrapped in ABS(), which would turn money owed into money held.
        $opDue = "(SELECT COALESCE(SUM(l2.amount), 0)
                     FROM mptv_operator_ledger l2
                    WHERE l2.tenant_id = o.tenant_id
                      AND l2.operator_id = o.id
                      AND l2.entry_date <= LAST_DAY(mm.month_start))";

        // The spine gives every operator a row in every month; this is how you
        // get the dormant ones back out again without hiding the fact they exist.
        $opBusy = "CASE WHEN COALESCE(tk.raised, 0) + COALESCE(tf.resolved, 0) + COALESCE(sa.sales, 0)
                          + COALESCE(br.replacements, 0) + COALESCE(lg.ledger_entries, 0) > 0
                        THEN 1 ELSE 0 END";

        $ds['operator_months'] = [
            'label'  => 'Operators by month',
            'module' => 'operators',
            'blurb'  => 'One row per operator per month — who was live, who joined or left, and that month\'s tickets, box sales, swaps and ledger movement.',
            'from'   => "FROM operators o
                         LEFT JOIN hubs      h ON h.id = o.hub_id              AND h.tenant_id = o.tenant_id
                         LEFT JOIN employees e ON e.id = o.service_incharge_id AND e.tenant_id = o.tenant_id

                         /* The month spine: 72 months ending with the current one,
                            built from two small literal lists rather than a calendar
                            table so it needs no migration and no maintenance. Joined
                            from the month the operator first existed — whichever of
                            created_at and activation_date is earlier. */
                         JOIN (SELECT DATE_SUB(DATE_FORMAT(CURDATE(), '%Y-%m-01'), INTERVAL s.n MONTH) AS month_start,
                                      DATE_FORMAT(DATE_SUB(DATE_FORMAT(CURDATE(), '%Y-%m-01'), INTERVAL s.n MONTH), '%Y-%m') AS ym
                                 FROM (SELECT u.n + v.n * 8 AS n
                                         FROM (SELECT 0 AS n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3
                                               UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7) u
                                         CROSS JOIN
                                              (SELECT 0 AS n UNION ALL SELECT 1 UNION ALL SELECT 2 UNION ALL SELECT 3
                                               UNION ALL SELECT 4 UNION ALL SELECT 5 UNION ALL SELECT 6 UNION ALL SELECT 7
                                               UNION ALL SELECT 8) v) s) mm
                           ON mm.month_start >= DATE_FORMAT(LEAST(DATE(o.created_at),
                                                                  COALESCE(o.activation_date, DATE(o.created_at))), '%Y-%m-01')

                         /* Tickets keyed on the month they were RAISED. */
                         LEFT JOIN (SELECT t1.tenant_id, t1.operator_id,
                                           DATE_FORMAT(t1.created_at, '%Y-%m') AS ym,
                                           COUNT(*) AS raised,
                                           SUM(CASE WHEN t1.status NOT IN ('resolved','closed') THEN 1 ELSE 0 END) AS raised_open,
                                           SUM(CASE WHEN t1.resolution_type = 'in_person' THEN 1 ELSE 0 END)       AS raised_visits,
                                           SUM(CASE WHEN t1.escalation_level > 0 THEN 1 ELSE 0 END)                AS raised_escalated
                                      FROM tickets t1
                                     WHERE t1.operator_id IS NOT NULL
                                     GROUP BY t1.tenant_id, t1.operator_id, DATE_FORMAT(t1.created_at, '%Y-%m')) tk
                           ON tk.tenant_id = o.tenant_id AND tk.operator_id = o.id AND tk.ym = mm.ym

                         /* And keyed on the month they were RESOLVED, which is a
                            different month for anything that took a while. Work done
                            in August belongs to August even when it was raised in July.
                            fix_minutes is carried rather than an average, so a summary
                            can weight it properly instead of averaging averages. */
                         LEFT JOIN (SELECT t2.tenant_id, t2.operator_id,
                                           DATE_FORMAT(t2.resolved_at, '%Y-%m') AS ym,
                                           COUNT(*) AS resolved,
                                           SUM(TIMESTAMPDIFF(MINUTE, t2.created_at, t2.resolved_at)) AS fix_minutes
                                      FROM tickets t2
                                     WHERE t2.operator_id IS NOT NULL AND t2.resolved_at IS NOT NULL
                                     GROUP BY t2.tenant_id, t2.operator_id, DATE_FORMAT(t2.resolved_at, '%Y-%m')) tf
                           ON tf.tenant_id = o.tenant_id AND tf.operator_id = o.id AND tf.ym = mm.ym

                         /* Sales. No stored total on the header (migration 147), so
                            the value is SUM(quantity * unit_price) over the lines.
                            Void sales are excluded — they did not happen. */
                         LEFT JOIN (SELECT s.tenant_id, s.operator_id,
                                           DATE_FORMAT(s.sold_on, '%Y-%m') AS ym,
                                           COUNT(DISTINCT s.id) AS sales,
                                           ROUND(COALESCE(SUM(si.quantity * si.unit_price), 0), 2) AS sale_value,
                                           ROUND(COALESCE(SUM(CASE WHEN s.payment_mode = 'credit'
                                                                   THEN si.quantity * si.unit_price ELSE 0 END), 0), 2) AS credit_value
                                      FROM mptv_sales s
                                      LEFT JOIN mptv_sale_items si ON si.sale_id = s.id AND si.tenant_id = s.tenant_id
                                     WHERE s.status = 'confirmed'
                                     GROUP BY s.tenant_id, s.operator_id, DATE_FORMAT(s.sold_on, '%Y-%m')) sa
                           ON sa.tenant_id = o.tenant_id AND sa.operator_id = o.id AND sa.ym = mm.ym

                         /* The ledger, split by direction rather than netted, because
                            a month that charged 20,000 and collected 20,000 is not the
                            same month as one where nothing moved. */
                         LEFT JOIN (SELECT l.tenant_id, l.operator_id,
                                           DATE_FORMAT(l.entry_date, '%Y-%m') AS ym,
                                           COUNT(*) AS ledger_entries,
                                           ROUND(SUM(CASE WHEN l.amount > 0 THEN l.amount  ELSE 0 END), 2) AS charged,
                                           ROUND(SUM(CASE WHEN l.amount < 0 THEN -l.amount ELSE 0 END), 2) AS settled,
                                           ROUND(SUM(l.amount), 2) AS ledger_net
                                      FROM mptv_operator_ledger l
                                     GROUP BY l.tenant_id, l.operator_id, DATE_FORMAT(l.entry_date, '%Y-%m')) lg
                           ON lg.tenant_id = o.tenant_id AND lg.operator_id = o.id AND lg.ym = mm.ym

                         /* Box replacements, and the cash sometimes given instead. */
                         LEFT JOIN (SELECT b.tenant_id, b.operator_id,
                                           DATE_FORMAT(b.replaced_on, '%Y-%m') AS ym,
                                           COUNT(*) AS replacements,
                                           SUM(CASE WHEN b.mode = 'swap' THEN 1 ELSE 0 END) AS swaps,
                                           SUM(CASE WHEN b.mode = 'cash' THEN 1 ELSE 0 END) AS cash_swaps,
                                           ROUND(COALESCE(SUM(b.cash_amount), 0), 2) AS cash_paid
                                      FROM mptv_box_replacements b
                                     GROUP BY b.tenant_id, b.operator_id, DATE_FORMAT(b.replaced_on, '%Y-%m')) br
                           ON br.tenant_id = o.tenant_id AND br.operator_id = o.id AND br.ym = mm.ym

                         /* The internet breakdown of migration 153. The three provider
                            names are the seeded mptv_line_provider list; anything else
                            the client adds later — and the 'Unallocated' rows the
                            backfill parked — lands in other_lines rather than vanishing. */
                         LEFT JOIN (SELECT ic.tenant_id, ic.operator_id,
                                           SUM(CASE WHEN ic.provider = 'TIC'      THEN ic.line_count ELSE 0 END) AS tic_lines,
                                           SUM(CASE WHEN ic.provider = 'RailWire' THEN ic.line_count ELSE 0 END) AS railwire_lines,
                                           SUM(CASE WHEN ic.provider = 'BSNL'     THEN ic.line_count ELSE 0 END) AS bsnl_lines,
                                           SUM(CASE WHEN ic.provider NOT IN ('TIC','RailWire','BSNL')
                                                    THEN ic.line_count ELSE 0 END) AS other_lines
                                      FROM operator_internet_counts ic
                                     GROUP BY ic.tenant_id, ic.operator_id) ip
                           ON ip.tenant_id = o.tenant_id AND ip.operator_id = o.id",
            'tenant_col'  => 'o.tenant_id',
            'date_fields' => [
                // A month is in the window when its 1st is. `month_end` is offered
                // beside it because a rolling window like "last 365 days" starts
                // mid-month, and which end of the month it should catch is a
                // judgement the reader is better placed to make than this file.
                'month'     => ['label' => 'Month',     'sql' => 'mm.month_start'],
                'month_end' => ['label' => 'Month end', 'sql' => 'LAST_DAY(mm.month_start)'],
            ],
            'default_date'    => 'month',
            'default_columns' => [
                'month', 'operator_code', 'code', 'name', 'area', 'taluk', 'hub_name', 'status',
                'stb_count', 'setup_box_count', 'internet_count',
                'tickets_raised', 'tickets_resolved', 'sale_value',
            ],
            'fields' => [
                // ── when ──────────────────────────────────────────────────────
                // Text, not date: '2026-08' is a month and rendering it as the 1st
                // would claim a precision it does not have. It still sorts
                // chronologically, because YYYY-MM sorts the same either way.
                'month' => ['label' => 'Month', 'sql' => 'mm.ym',              'type' => 'text'],
                'year'  => ['label' => 'Year',  'sql' => 'YEAR(mm.month_start)', 'type' => 'number'],

                // ── who ───────────────────────────────────────────────────────
                'operator_code'   => ['label' => 'Code',            'sql' => 'o.operator_code',  'type' => 'text'],
                'code'            => ['label' => 'TCCL ID',         'sql' => 'o.code',           'type' => 'text'],
                'name'            => ['label' => 'Operator',        'sql' => 'o.name',           'type' => 'text'],
                'network_name'    => ['label' => 'Network',         'sql' => 'o.network_name',   'type' => 'text'],
                'contact_person'  => ['label' => 'Contact',         'sql' => 'o.contact_person', 'type' => 'text', 'group' => false],
                'phone'           => ['label' => 'Phone',           'sql' => 'o.phone',          'type' => 'text', 'group' => false],
                'area'            => ['label' => 'Area',            'sql' => 'o.area',           'type' => 'text'],
                'taluk'           => ['label' => 'Taluk',           'sql' => 'o.taluk',          'type' => 'text'],
                'district'        => ['label' => 'District',        'sql' => 'o.district',       'type' => 'text'],
                'hub_name'        => ['label' => 'Hub',             'sql' => 'h.name',           'type' => 'text'],
                'service_incharge'=> ['label' => 'Service incharge','sql' => 'e.name',           'type' => 'text'],
                'line_provider'   => ['label' => 'Line provider',   'sql' => 'o.line_provider',  'type' => 'text'],
                'status'          => ['label' => 'Status now',      'sql' => 'o.status',         'type' => 'enum', 'options' => ['active', 'inactive']],

                // ── how big, as the record stands today ───────────────────────
                'stb_count'       => ['label' => 'STBs (now)',            'sql' => 'o.stb_count',       'type' => 'number', 'group' => false],
                'setup_box_count' => ['label' => 'Setup boxes (now)',     'sql' => 'o.setup_box_count', 'type' => 'number', 'group' => false],
                'internet_count'  => ['label' => 'Internet lines (now)',  'sql' => 'o.internet_count',  'type' => 'number', 'group' => false],
                'subscriber_base' => ['label' => 'Total lines (now)',     'sql' => 'o.stb_count + o.internet_count', 'type' => 'number', 'group' => false],
                'tic_lines'       => ['label' => 'TIC lines (now)',       'sql' => 'COALESCE(ip.tic_lines, 0)',      'type' => 'number', 'group' => false],
                'railwire_lines'  => ['label' => 'RailWire lines (now)',  'sql' => 'COALESCE(ip.railwire_lines, 0)', 'type' => 'number', 'group' => false],
                'bsnl_lines'      => ['label' => 'BSNL lines (now)',      'sql' => 'COALESCE(ip.bsnl_lines, 0)',     'type' => 'number', 'group' => false],
                'other_lines'     => ['label' => 'Other/unallocated (now)','sql' => 'COALESCE(ip.other_lines, 0)',   'type' => 'number', 'group' => false],
                'size_band' => [
                    // The same bands as the Operators dataset, deliberately: two
                    // reports that band the same figure differently are two reports
                    // nobody can put side by side.
                    'label' => 'Size band (now)',
                    'type'  => 'text',
                    'sql'   => "CASE
                                  WHEN (o.stb_count + o.internet_count) = 0    THEN '9 Not recorded'
                                  WHEN (o.stb_count + o.internet_count) < 100  THEN '0 Under 100'
                                  WHEN (o.stb_count + o.internet_count) < 500  THEN '1 100-499'
                                  WHEN (o.stb_count + o.internet_count) < 1000 THEN '2 500-999'
                                  ELSE '3 1000+' END",
                ],

                // ── what the month did to the base ────────────────────────────
                'live_at_month_end'      => ['label' => 'Live at month end', 'sql' => $opLive, 'type' => 'bool'],
                'added_this_month'       => ['label' => 'Added this month',  'type' => 'bool',
                                             'sql' => "CASE WHEN DATE_FORMAT(o.created_at, '%Y-%m') = mm.ym THEN 1 ELSE 0 END"],
                'activated_this_month'   => ['label' => 'Activated this month', 'type' => 'bool',
                                             'sql' => "CASE WHEN o.activation_date IS NOT NULL
                                                             AND DATE_FORMAT(o.activation_date, '%Y-%m') = mm.ym THEN 1 ELSE 0 END"],
                'deactivated_this_month' => ['label' => 'Deactivated this month', 'type' => 'bool',
                                             'sql' => "CASE WHEN o.deactivation_date IS NOT NULL
                                                             AND DATE_FORMAT(o.deactivation_date, '%Y-%m') = mm.ym THEN 1 ELSE 0 END"],
                'month_event' => [
                    // One readable column for "what changed", for grouping. No
                    // ordering prefix: these four sort acceptably as words, and a
                    // prefix would have to be taught to the frontend's strip list.
                    'label' => 'Change this month',
                    'type'  => 'text',
                    'sql'   => "CASE
                                  WHEN o.deactivation_date IS NOT NULL AND DATE_FORMAT(o.deactivation_date, '%Y-%m') = mm.ym THEN 'Deactivated'
                                  WHEN o.activation_date   IS NOT NULL AND DATE_FORMAT(o.activation_date,   '%Y-%m') = mm.ym THEN 'Activated'
                                  WHEN DATE_FORMAT(o.created_at, '%Y-%m') = mm.ym                                            THEN 'Added'
                                  ELSE 'No change' END",
                ],
                'had_activity' => ['label' => 'Anything happened', 'sql' => $opBusy, 'type' => 'bool'],

                // ── what happened in the month ────────────────────────────────
                'tickets_raised'   => ['label' => 'Tickets raised',    'sql' => 'COALESCE(tk.raised, 0)',           'type' => 'number', 'group' => false],
                'tickets_resolved' => ['label' => 'Tickets resolved',  'sql' => 'COALESCE(tf.resolved, 0)',         'type' => 'number', 'group' => false],
                'still_open'       => ['label' => 'Raised, still open','sql' => 'COALESCE(tk.raised_open, 0)',      'type' => 'number', 'group' => false],
                'site_visits'      => ['label' => 'Truck rolls',       'sql' => 'COALESCE(tk.raised_visits, 0)',    'type' => 'number', 'group' => false],
                'escalated'        => ['label' => 'Escalated',         'sql' => 'COALESCE(tk.raised_escalated, 0)', 'type' => 'number', 'group' => false],
                'avg_fix_hours'    => ['label' => 'Avg fix (h)',       'sql' => 'ROUND(tf.fix_minutes / NULLIF(tf.resolved, 0) / 60, 2)', 'type' => 'number', 'group' => false],

                'sales'            => ['label' => 'Sales',             'sql' => 'COALESCE(sa.sales, 0)',        'type' => 'number', 'group' => false],
                'sale_value'       => ['label' => 'Sold to operator',  'sql' => 'COALESCE(sa.sale_value, 0)',   'type' => 'money',  'group' => false],
                'credit_value'     => ['label' => 'Sold on credit',    'sql' => 'COALESCE(sa.credit_value, 0)', 'type' => 'money',  'group' => false],

                'box_replacements' => ['label' => 'Box replacements',  'sql' => 'COALESCE(br.replacements, 0)', 'type' => 'number', 'group' => false],
                'box_swaps'        => ['label' => 'Boxes swapped',     'sql' => 'COALESCE(br.swaps, 0)',        'type' => 'number', 'group' => false],
                'cash_in_lieu'     => ['label' => 'Cash instead',      'sql' => 'COALESCE(br.cash_swaps, 0)',   'type' => 'number', 'group' => false],
                'cash_paid'        => ['label' => 'Cash paid out',     'sql' => 'COALESCE(br.cash_paid, 0)',    'type' => 'money',  'group' => false],

                'charged'          => ['label' => 'Charged',           'sql' => 'COALESCE(lg.charged, 0)',    'type' => 'money', 'group' => false],
                'settled'          => ['label' => 'Settled',           'sql' => 'COALESCE(lg.settled, 0)',    'type' => 'money', 'group' => false],
                'ledger_net'       => ['label' => 'Ledger movement',   'sql' => 'COALESCE(lg.ledger_net, 0)', 'type' => 'money', 'group' => false],
                'closing_due'      => ['label' => 'Owed at month end', 'sql' => $opDue,                       'type' => 'money', 'group' => false],
            ],
            'measures' => [
                // The only safe way to count operators across more than one month.
                'count'            => ['label' => 'Operators',         'sql' => 'COUNT(DISTINCT o.id)', 'type' => 'number'],
                'operator_months'  => ['label' => 'Operator-months',   'sql' => 'COUNT(*)',             'type' => 'number'],
                'live'             => ['label' => 'Live at month end', 'sql' => 'SUM(' . $opLive . ')', 'type' => 'number'],
                'added'            => ['label' => 'Added',             'type' => 'number',
                                       'sql' => "SUM(CASE WHEN DATE_FORMAT(o.created_at, '%Y-%m') = mm.ym THEN 1 ELSE 0 END)"],
                'activated'        => ['label' => 'Activated',         'type' => 'number',
                                       'sql' => "SUM(CASE WHEN o.activation_date IS NOT NULL
                                                            AND DATE_FORMAT(o.activation_date, '%Y-%m') = mm.ym THEN 1 ELSE 0 END)"],
                'deactivated'      => ['label' => 'Deactivated',       'type' => 'number',
                                       'sql' => "SUM(CASE WHEN o.deactivation_date IS NOT NULL
                                                            AND DATE_FORMAT(o.deactivation_date, '%Y-%m') = mm.ym THEN 1 ELSE 0 END)"],
                'serviced'         => ['label' => 'Operators serviced','sql' => 'SUM(' . $opBusy . ')', 'type' => 'number'],

                'tickets_raised'   => ['label' => 'Tickets raised',   'sql' => 'SUM(COALESCE(tk.raised, 0))',           'type' => 'number'],
                'tickets_resolved' => ['label' => 'Tickets resolved', 'sql' => 'SUM(COALESCE(tf.resolved, 0))',         'type' => 'number'],
                'site_visits'      => ['label' => 'Truck rolls',      'sql' => 'SUM(COALESCE(tk.raised_visits, 0))',    'type' => 'number'],
                'escalated'        => ['label' => 'Escalated',        'sql' => 'SUM(COALESCE(tk.raised_escalated, 0))', 'type' => 'number'],
                // Weighted, not an average of averages: the minutes and the count
                // are both carried up so the division happens once, at the end.
                'avg_fix_hours'    => ['label' => 'Avg fix (h)',      'sql' => 'ROUND(SUM(tf.fix_minutes) / NULLIF(SUM(tf.resolved), 0) / 60, 2)', 'type' => 'number'],

                'sales'            => ['label' => 'Sales',            'sql' => 'SUM(COALESCE(sa.sales, 0))',                    'type' => 'number'],
                'sale_value'       => ['label' => 'Sold to operator', 'sql' => 'ROUND(SUM(COALESCE(sa.sale_value, 0)), 2)',     'type' => 'money'],
                'credit_value'     => ['label' => 'Sold on credit',   'sql' => 'ROUND(SUM(COALESCE(sa.credit_value, 0)), 2)',   'type' => 'money'],

                'box_replacements' => ['label' => 'Box replacements', 'sql' => 'SUM(COALESCE(br.replacements, 0))',             'type' => 'number'],
                'cash_paid'        => ['label' => 'Cash paid out',    'sql' => 'ROUND(SUM(COALESCE(br.cash_paid, 0)), 2)',      'type' => 'money'],

                'charged'          => ['label' => 'Charged',          'sql' => 'ROUND(SUM(COALESCE(lg.charged, 0)), 2)',        'type' => 'money'],
                'settled'          => ['label' => 'Settled',          'sql' => 'ROUND(SUM(COALESCE(lg.settled, 0)), 2)',        'type' => 'money'],
                'ledger_net'       => ['label' => 'Ledger movement',  'sql' => 'ROUND(SUM(COALESCE(lg.ledger_net, 0)), 2)',     'type' => 'money'],
                'closing_due'      => ['label' => 'Owed at month end','sql' => 'ROUND(SUM(' . $opDue . '), 2)',                 'type' => 'money'],

                // An average is grain-safe where a SUM is not: every operator
                // contributes one row per month, so the mean is unchanged.
                'avg_lines'        => ['label' => 'Avg lines (now)',  'sql' => 'ROUND(AVG(o.stb_count + o.internet_count), 1)', 'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // RECHARGES — collection. `period_due` has existed since migration 130
        // and nothing reported against it; ageing is the whole reason it is here.
        // ─────────────────────────────────────────────────────────────────────
        $ds['recharges'] = [
            'label'  => 'Recharges',
            'module' => 'recharges',
            'blurb'  => 'Collection — what was billed, what came in, what is overdue and by how long.',
            'from'   => 'FROM recharges r
                         LEFT JOIN customers c ON c.id = r.customer_id AND c.tenant_id = r.tenant_id
                         LEFT JOIN hubs      h ON h.id = c.hub_id      AND h.tenant_id = c.tenant_id
                         /* Same as customers: a recharge belongs to a customer, and
                            customers no longer carry an operator. recharges.operator_id
                            never existed. */',
            'tenant_col'  => 'r.tenant_id',
            'date_fields' => [
                'period_start' => ['label' => 'Cycle start', 'sql' => 'r.period_start'],
                'period_due'   => ['label' => 'Due on',      'sql' => 'r.period_due'],
                'paid_on'      => ['label' => 'Paid on',     'sql' => 'r.paid_on'],
                'created_at'   => ['label' => 'Raised on',   'sql' => 'r.created_at'],
            ],
            'default_date'    => 'period_start',
            'default_columns' => ['period_month', 'customer_name', 'customer_area', 'amount', 'status', 'period_due', 'paid_on'],
            'fields' => [
                'period_month'  => ['label' => 'Period',        'sql' => 'r.period_month',  'type' => 'text'],
                'period_start'  => ['label' => 'Cycle from',    'sql' => 'r.period_start',  'type' => 'date', 'group' => false],
                'period_due'    => ['label' => 'Due',           'sql' => 'r.period_due',    'type' => 'date', 'group' => false],
                'customer_name' => ['label' => 'Customer',      'sql' => 'c.name',          'type' => 'text'],
                'customer_code' => ['label' => 'Customer code', 'sql' => 'c.customer_code', 'type' => 'text'],
                'customer_area' => ['label' => 'Area',          'sql' => 'c.area',          'type' => 'text'],
                'customer_phone'=> ['label' => 'Phone',         'sql' => 'c.phone',         'type' => 'text', 'group' => false],
                'billing_cycle' => ['label' => 'Billing cycle', 'sql' => 'c.billing_cycle', 'type' => 'enum', 'options' => Mptv::BILLING_CYCLES],
                'hub_name'      => ['label' => 'Hub',           'sql' => 'h.name',          'type' => 'text'],
                'amount'        => ['label' => 'Amount',        'sql' => 'r.amount',        'type' => 'money', 'group' => false],
                'status'        => ['label' => 'Status',        'sql' => 'r.status',        'type' => 'enum', 'options' => Mptv::RECHARGE_STATUSES],
                'method'        => ['label' => 'Method',        'sql' => 'r.method',        'type' => 'enum', 'options' => Mptv::RECHARGE_METHODS],
                'paid_on'       => ['label' => 'Paid on',       'sql' => 'r.paid_on',       'type' => 'date', 'group' => false],
                'reference_no'  => ['label' => 'Reference',     'sql' => 'r.reference_no',  'type' => 'text', 'group' => false],
                'created_at'    => ['label' => 'Raised',        'sql' => 'r.created_at',    'type' => 'datetime', 'group' => false],

                'days_overdue'  => ['label' => 'Days overdue',  'sql' => "CASE WHEN r.status = 'paid' THEN 0 ELSE GREATEST(0, DATEDIFF(CURDATE(), r.period_due)) END", 'type' => 'number', 'group' => false],
                'days_to_pay'   => ['label' => 'Days to pay',   'sql' => 'DATEDIFF(r.paid_on, r.period_start)', 'type' => 'number', 'group' => false],
                // The classic receivables ageing bands. Every collections call
                // list in the world is sorted on this column.
                'ageing_bucket' => [
                    'label' => 'Ageing',
                    'type'  => 'text',
                    'sql'   => "CASE
                                  WHEN r.status = 'paid'                                   THEN '0 Paid'
                                  WHEN r.period_due IS NULL                                THEN '9 No due date'
                                  WHEN DATEDIFF(CURDATE(), r.period_due) <= 0              THEN '1 Not yet due'
                                  WHEN DATEDIFF(CURDATE(), r.period_due) <= 15             THEN '2 1-15 days'
                                  WHEN DATEDIFF(CURDATE(), r.period_due) <= 30             THEN '3 16-30 days'
                                  WHEN DATEDIFF(CURDATE(), r.period_due) <= 60             THEN '4 31-60 days'
                                  ELSE '5 Over 60 days' END",
                ],
            ],
            'measures' => [
                'count'           => ['label' => 'Recharges',      'sql' => 'COUNT(*)',                                                            'type' => 'number'],
                'paid_count'      => ['label' => 'Paid',           'sql' => "SUM(CASE WHEN r.status = 'paid' THEN 1 ELSE 0 END)",                  'type' => 'number'],
                'pending_count'   => ['label' => 'Unpaid',         'sql' => "SUM(CASE WHEN r.status <> 'paid' THEN 1 ELSE 0 END)",                 'type' => 'number'],
                'billed'          => ['label' => 'Billed',         'sql' => 'ROUND(SUM(r.amount), 2)',                                             'type' => 'money'],
                'collected'       => ['label' => 'Collected',      'sql' => "ROUND(SUM(CASE WHEN r.status = 'paid' THEN r.amount ELSE 0 END), 2)", 'type' => 'money'],
                'outstanding'     => ['label' => 'Outstanding',    'sql' => "ROUND(SUM(CASE WHEN r.status <> 'paid' THEN r.amount ELSE 0 END), 2)",'type' => 'money'],
                'collection_rate' => ['label' => 'Collection %',   'sql' => "ROUND(100 * SUM(CASE WHEN r.status = 'paid' THEN r.amount ELSE 0 END) / NULLIF(SUM(r.amount), 0), 1)", 'type' => 'percent'],
                'avg_amount'      => ['label' => 'Avg recharge',   'sql' => 'ROUND(AVG(r.amount), 2)',                                             'type' => 'money'],
                'avg_days_to_pay' => ['label' => 'Avg days to pay','sql' => 'ROUND(AVG(DATEDIFF(r.paid_on, r.period_start)), 1)',                   'type' => 'number'],
                'payers'          => ['label' => 'Payers',         'sql' => 'COUNT(DISTINCT r.customer_id)',                                       'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // HUBS — coverage and load.
        //
        // The counts are correlated subqueries rather than joins on purpose. A
        // hub row fans out into thousands of customers and tickets; joining them
        // and then aggregating would multiply every other count on the row. MP
        // TV has tens of hubs, not thousands, so N subqueries over an indexed
        // hub_id is both correct and cheap. See ListQuery's note on why the
        // COUNT never carries the select list — the same reasoning, inverted.
        // ─────────────────────────────────────────────────────────────────────
        $ds['hubs'] = [
            'label'  => 'Hubs',
            'module' => 'hubs',
            'blurb'  => 'Network nodes — who they serve, how loaded they are, and which have nobody on them.',
            'from'   => 'FROM hubs h',
            'tenant_col'  => 'h.tenant_id',
            'date_fields' => [
                'created_at' => ['label' => 'Added on', 'sql' => 'h.created_at'],
            ],
            'default_date'    => 'created_at',
            'default_columns' => ['hub_code', 'name', 'area', 'status', 'customers', 'operators', 'technicians', 'open_tickets'],
            'fields' => [
                'hub_code'      => ['label' => 'Code',      'sql' => 'h.hub_code',      'type' => 'text'],
                'name'          => ['label' => 'Hub',       'sql' => 'h.name',          'type' => 'text'],
                'area'          => ['label' => 'Area',      'sql' => 'h.area',          'type' => 'text'],
                'taluk'         => ['label' => 'Taluk',     'sql' => 'h.taluk',         'type' => 'text'],
                'district'      => ['label' => 'District',  'sql' => 'h.district',      'type' => 'text'],
                'state'         => ['label' => 'State',     'sql' => 'h.state',         'type' => 'text'],
                'status'        => ['label' => 'Status',    'sql' => 'h.status',        'type' => 'enum', 'options' => ['active', 'inactive']],
                'radius_km'     => ['label' => 'Radius km', 'sql' => 'h.radius_km',     'type' => 'number', 'group' => false],
                'tcoa_incharge' => ['label' => 'TCOA incharge', 'sql' => 'h.tcoa_incharge', 'type' => 'text'],
                'latitude'      => ['label' => 'Latitude',  'sql' => 'h.latitude',      'type' => 'number', 'group' => false],
                'longitude'     => ['label' => 'Longitude', 'sql' => 'h.longitude',     'type' => 'number', 'group' => false],
                'created_at'    => ['label' => 'Added',     'sql' => 'h.created_at',    'type' => 'datetime', 'group' => false],

                'customers'        => ['label' => 'Customers',    'sql' => '(SELECT COUNT(*) FROM customers cc WHERE cc.hub_id = h.id AND cc.tenant_id = h.tenant_id)', 'type' => 'number', 'group' => false],
                'active_customers' => ['label' => 'Active customers', 'sql' => "(SELECT COUNT(*) FROM customers cc WHERE cc.hub_id = h.id AND cc.tenant_id = h.tenant_id AND cc.status = 'active')", 'type' => 'number', 'group' => false],
                'operators'        => ['label' => 'Operators',    'sql' => '(SELECT COUNT(*) FROM operators oo WHERE oo.hub_id = h.id AND oo.tenant_id = h.tenant_id AND oo.status <> \'draft\')', 'type' => 'number', 'group' => false],
                'technicians'      => ['label' => 'Technicians',  'sql' => "(SELECT COUNT(*) FROM employees ee WHERE ee.hub_id = h.id AND ee.tenant_id = h.tenant_id AND ee.staff_role = 'field_technician' AND ee.status = 'active')", 'type' => 'number', 'group' => false],
                'machines'         => ['label' => 'Assets',       'sql' => "(SELECT COUNT(*) FROM machines mm WHERE mm.hub_id = h.id AND mm.tenant_id = h.tenant_id AND mm.status <> 'scrapped')", 'type' => 'number', 'group' => false],
                'open_tickets'     => ['label' => 'Open tickets', 'sql' => "(SELECT COUNT(*) FROM tickets tt WHERE tt.hub_id = h.id AND tt.tenant_id = h.tenant_id AND tt.status NOT IN ('resolved','closed'))", 'type' => 'number', 'group' => false],
                'tickets_30d'      => ['label' => 'Tickets (30d)','sql' => '(SELECT COUNT(*) FROM tickets tt WHERE tt.hub_id = h.id AND tt.tenant_id = h.tenant_id AND tt.created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY))', 'type' => 'number', 'group' => false],
                'lines_served'     => ['label' => 'Operator lines', 'sql' => '(SELECT COALESCE(SUM(oo.stb_count + oo.internet_count), 0) FROM operators oo WHERE oo.hub_id = h.id AND oo.tenant_id = h.tenant_id AND oo.status <> \'draft\')', 'type' => 'number', 'group' => false],

                // §9.3 — a hub carrying open work with nobody mapped to it. The
                // single most actionable row on any hub report.
                'staffing' => [
                    'label' => 'Staffing',
                    'type'  => 'text',
                    'sql'   => "CASE
                                  WHEN (SELECT COUNT(*) FROM employees ee WHERE ee.hub_id = h.id AND ee.tenant_id = h.tenant_id AND ee.staff_role = 'field_technician' AND ee.status = 'active') > 0
                                    THEN 'Staffed'
                                  WHEN (SELECT COUNT(*) FROM tickets tt WHERE tt.hub_id = h.id AND tt.tenant_id = h.tenant_id AND tt.status NOT IN ('resolved','closed')) > 0
                                    THEN 'Unstaffed with open work'
                                  ELSE 'Unstaffed' END",
                ],
                'fault_rate_per_100' => [
                    'label' => 'Faults per 100 customers (30d)',
                    'type'  => 'number',
                    'group' => false,
                    'sql'   => 'ROUND(100 * (SELECT COUNT(*) FROM tickets tt WHERE tt.hub_id = h.id AND tt.tenant_id = h.tenant_id AND tt.created_at >= DATE_SUB(NOW(), INTERVAL 30 DAY))
                                / NULLIF((SELECT COUNT(*) FROM customers cc WHERE cc.hub_id = h.id AND cc.tenant_id = h.tenant_id), 0), 1)',
                ],
            ],
            'measures' => [
                'count'            => ['label' => 'Hubs',            'sql' => 'COUNT(*)',                                             'type' => 'number'],
                'active'           => ['label' => 'Active',          'sql' => "SUM(CASE WHEN h.status = 'active' THEN 1 ELSE 0 END)", 'type' => 'number'],
                'customers_total'  => ['label' => 'Customers',       'sql' => 'SUM((SELECT COUNT(*) FROM customers cc WHERE cc.hub_id = h.id AND cc.tenant_id = h.tenant_id))', 'type' => 'number'],
                'operators_total'  => ['label' => 'Operators',       'sql' => 'SUM((SELECT COUNT(*) FROM operators oo WHERE oo.hub_id = h.id AND oo.tenant_id = h.tenant_id AND oo.status <> \'draft\'))', 'type' => 'number'],
                'technicians_total'=> ['label' => 'Technicians',     'sql' => "SUM((SELECT COUNT(*) FROM employees ee WHERE ee.hub_id = h.id AND ee.tenant_id = h.tenant_id AND ee.staff_role = 'field_technician' AND ee.status = 'active'))", 'type' => 'number'],
                'open_tickets_total'=> ['label' => 'Open tickets',   'sql' => "SUM((SELECT COUNT(*) FROM tickets tt WHERE tt.hub_id = h.id AND tt.tenant_id = h.tenant_id AND tt.status NOT IN ('resolved','closed')))", 'type' => 'number'],
                'avg_radius'       => ['label' => 'Avg radius km',   'sql' => 'ROUND(AVG(h.radius_km), 1)',                           'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // MACHINES — the STB / equipment register.
        // ─────────────────────────────────────────────────────────────────────
        $ds['machines'] = [
            'label'  => 'Assets',
            'module' => 'machines',
            'blurb'  => 'Owned equipment — where it sits, what expires, what is due maintenance.',
            // `machines` holds assets, stock and spares together. A report called
            // Assets must return assets, so it is scoped here rather than leaving
            // the reader to remember a Class filter. Stock and spares are the
            // sibling dataset below.
            'base_where' => "m.inventory_class = 'asset'",
            'from'   => 'FROM machines m
                         LEFT JOIN hubs      h ON h.id = m.hub_id      AND h.tenant_id = m.tenant_id
                         LEFT JOIN customers c ON c.id = m.customer_id AND c.tenant_id = m.tenant_id',
            'tenant_col'  => 'm.tenant_id',
            'date_fields' => [
                'created_at'            => ['label' => 'Added on',          'sql' => 'm.created_at'],
                'installed_date'        => ['label' => 'Installed on',      'sql' => 'm.installed_date'],
                'expiry_date'           => ['label' => 'Expires on',        'sql' => 'm.expiry_date'],
                'next_maintenance_date' => ['label' => 'Maintenance due on', 'sql' => 'm.next_maintenance_date'],
            ],
            'default_date'    => 'created_at',
            'default_columns' => ['machine_code', 'make', 'model', 'serial_no', 'status', 'hub_name', 'customer_name', 'expiry_date'],
            'fields' => [
                'machine_code'    => ['label' => 'Asset ID',     'sql' => 'm.machine_id',      'type' => 'text'],
                'make'            => ['label' => 'Make',         'sql' => 'm.make',            'type' => 'text'],
                'model'           => ['label' => 'Model',        'sql' => 'm.model',           'type' => 'text'],
                'serial_no'       => ['label' => 'Serial no',    'sql' => 'm.serial_no',       'type' => 'text', 'group' => false],
                'category'        => ['label' => 'Category',     'sql' => 'm.category',        'type' => 'text'],
                'item_type'       => ['label' => 'Item type',    'sql' => 'm.item_type',       'type' => 'text'],
                'inventory_class' => ['label' => 'Class',        'sql' => 'm.inventory_class', 'type' => 'enum', 'options' => Mptv::INVENTORY_CLASSES],
                'status'          => ['label' => 'Status',       'sql' => 'm.status',          'type' => 'enum', 'options' => Mptv::MACHINE_STATUSES],
                'hub_name'        => ['label' => 'Hub',          'sql' => 'h.name',            'type' => 'text'],
                'customer_name'   => ['label' => 'With customer','sql' => 'c.name',            'type' => 'text'],
                'location_name'   => ['label' => 'Location',     'sql' => 'm.location_name',   'type' => 'text'],
                'installed_date'  => ['label' => 'Installed',    'sql' => 'm.installed_date',  'type' => 'date', 'group' => false],
                'warranty_expiry' => ['label' => 'Warranty to',  'sql' => 'm.warranty_expiry', 'type' => 'date', 'group' => false],
                'expiry_date'     => ['label' => 'Expires',      'sql' => 'm.expiry_date',     'type' => 'date', 'group' => false],
                'maintenance_required'  => ['label' => 'Maintenance?',  'sql' => 'm.maintenance_required',  'type' => 'bool'],
                'maintenance_frequency' => ['label' => 'Frequency',     'sql' => 'm.maintenance_frequency', 'type' => 'enum', 'options' => Mptv::MAINTENANCE_FREQUENCIES],
                'last_maintenance_date' => ['label' => 'Last serviced', 'sql' => 'm.last_maintenance_date', 'type' => 'date', 'group' => false],
                'next_maintenance_date' => ['label' => 'Service due',   'sql' => 'm.next_maintenance_date', 'type' => 'date', 'group' => false],
                'created_at'      => ['label' => 'Added',        'sql' => 'm.created_at',      'type' => 'datetime', 'group' => false],
                'days_to_expiry'  => ['label' => 'Days to expiry', 'sql' => 'DATEDIFF(m.expiry_date, CURDATE())', 'type' => 'number', 'group' => false],
                'maintenance_state' => [
                    'label' => 'Maintenance state',
                    'type'  => 'text',
                    'sql'   => "CASE
                                  WHEN m.maintenance_required = 0                                            THEN '3 Not required'
                                  WHEN m.next_maintenance_date IS NULL                                       THEN '0 Never scheduled'
                                  WHEN m.next_maintenance_date <= CURDATE()                                  THEN '0 Overdue'
                                  WHEN m.next_maintenance_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY)       THEN '1 Due in 30 days'
                                  ELSE '2 Scheduled' END",
                ],
            ],
            'measures' => [
                'count'                => ['label' => 'Assets',          'sql' => 'COUNT(*)',                                                       'type' => 'number'],
                'in_stock'             => ['label' => 'In stock',        'sql' => "SUM(CASE WHEN m.status = 'in_stock' THEN 1 ELSE 0 END)",         'type' => 'number'],
                'issued'               => ['label' => 'Issued',          'sql' => "SUM(CASE WHEN m.status = 'issued' THEN 1 ELSE 0 END)",           'type' => 'number'],
                'active'               => ['label' => 'Active',          'sql' => "SUM(CASE WHEN m.status = 'active' THEN 1 ELSE 0 END)",           'type' => 'number'],
                'under_repair'         => ['label' => 'Under repair',    'sql' => "SUM(CASE WHEN m.status = 'under_repair' THEN 1 ELSE 0 END)",     'type' => 'number'],
                'scrapped'             => ['label' => 'Scrapped',        'sql' => "SUM(CASE WHEN m.status = 'scrapped' THEN 1 ELSE 0 END)",         'type' => 'number'],
                'expiring_30d'         => ['label' => 'Expiring in 30d', 'sql' => 'SUM(CASE WHEN m.expiry_date IS NOT NULL AND m.expiry_date <= DATE_ADD(CURDATE(), INTERVAL 30 DAY) THEN 1 ELSE 0 END)', 'type' => 'number'],
                'maintenance_overdue'  => ['label' => 'Service overdue', 'sql' => 'SUM(CASE WHEN m.maintenance_required = 1 AND (m.next_maintenance_date IS NULL OR m.next_maintenance_date <= CURDATE()) THEN 1 ELSE 0 END)', 'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // MACHINE MOVEMENTS — the in/out ledger and §6.7 serial verification.
        // ─────────────────────────────────────────────────────────────────────
        $ds['machine_movements'] = [
            'label'  => 'Asset movements',
            'module' => 'machine_movements',
            'blurb'  => 'Equipment in and out — who took what, and whether the serial matched on return.',
            'from'   => 'FROM machine_movements mm
                         LEFT JOIN machines  m ON m.id = mm.machine_id  AND m.tenant_id = mm.tenant_id
                         LEFT JOIN employees e ON e.id = mm.employee_id AND e.tenant_id = mm.tenant_id
                         LEFT JOIN tickets   t ON t.id = mm.ticket_id   AND t.tenant_id = mm.tenant_id
                         LEFT JOIN hubs      h ON h.id = m.hub_id       AND h.tenant_id = mm.tenant_id',
            'tenant_col'  => 'mm.tenant_id',
            'date_fields' => [
                'moved_at'   => ['label' => 'Moved on', 'sql' => 'mm.moved_at'],
                'created_at' => ['label' => 'Logged on', 'sql' => 'mm.created_at'],
            ],
            'default_date'    => 'moved_at',
            'default_columns' => ['moved_at', 'direction', 'machine_code', 'make', 'employee_name', 'ticket_number', 'purpose'],
            'fields' => [
                'moved_at'          => ['label' => 'Moved at',     'sql' => 'mm.moved_at',           'type' => 'datetime', 'group' => false],
                'direction'         => ['label' => 'Direction',    'sql' => 'mm.direction',          'type' => 'enum', 'options' => ['out', 'in']],
                'machine_code'      => ['label' => 'Asset',        'sql' => 'm.machine_id',          'type' => 'text'],
                'make'              => ['label' => 'Make',         'sql' => 'm.make',                'type' => 'text'],
                'model'             => ['label' => 'Model',        'sql' => 'm.model',               'type' => 'text'],
                'serial_no'         => ['label' => 'Serial (book)','sql' => 'm.serial_no',           'type' => 'text', 'group' => false],
                'verified_make'     => ['label' => 'Make (seen)',  'sql' => 'mm.verified_make',      'type' => 'text', 'group' => false],
                'verified_serial_no'=> ['label' => 'Serial (seen)','sql' => 'mm.verified_serial_no', 'type' => 'text', 'group' => false],
                'serial_matched'    => ['label' => 'Serial matched','sql' => 'mm.serial_matched',    'type' => 'bool'],
                'serial_check'      => ['label' => 'Serial check', 'sql' => "CASE WHEN mm.serial_matched = 1 THEN 'Matched' WHEN mm.verified_serial_no IS NULL OR mm.verified_serial_no = '' THEN 'Not checked' ELSE 'MISMATCH' END", 'type' => 'text'],
                'employee_name'     => ['label' => 'Staff',        'sql' => 'e.name',                'type' => 'text'],
                'staff_role'        => ['label' => 'Role',         'sql' => 'e.staff_role',          'type' => 'enum', 'options' => StaffRole::allKeys()],
                'ticket_number'     => ['label' => 'Ticket',       'sql' => 't.ticket_number',       'type' => 'text', 'group' => false],
                'hub_name'          => ['label' => 'Hub',          'sql' => 'h.name',                'type' => 'text'],
                'purpose'           => ['label' => 'Purpose',      'sql' => 'mm.purpose',            'type' => 'text'],
                'month'             => ['label' => 'Month',        'sql' => "DATE_FORMAT(mm.moved_at, '%Y-%m')", 'type' => 'text'],
                'day'               => ['label' => 'Day',          'sql' => 'DATE(mm.moved_at)',     'type' => 'date'],
            ],
            'measures' => [
                'count'          => ['label' => 'Movements',      'sql' => 'COUNT(*)',                                                            'type' => 'number'],
                'out_count'      => ['label' => 'Out',            'sql' => "SUM(CASE WHEN mm.direction = 'out' THEN 1 ELSE 0 END)",               'type' => 'number'],
                'in_count'       => ['label' => 'In',             'sql' => "SUM(CASE WHEN mm.direction = 'in' THEN 1 ELSE 0 END)",                'type' => 'number'],
                'mismatches'     => ['label' => 'Serial mismatch','sql' => "SUM(CASE WHEN mm.verified_serial_no IS NOT NULL AND mm.verified_serial_no <> '' AND mm.serial_matched = 0 THEN 1 ELSE 0 END)", 'type' => 'number'],
                'mismatch_rate'  => ['label' => 'Mismatch %',     'sql' => "ROUND(100 * SUM(CASE WHEN mm.verified_serial_no IS NOT NULL AND mm.verified_serial_no <> '' AND mm.serial_matched = 0 THEN 1 ELSE 0 END) / NULLIF(SUM(CASE WHEN mm.verified_serial_no IS NOT NULL AND mm.verified_serial_no <> '' THEN 1 ELSE 0 END), 0), 1)", 'type' => 'percent'],
                'machines'       => ['label' => 'Assets moved',   'sql' => 'COUNT(DISTINCT mm.machine_id)',                                       'type' => 'number'],
                'staff'          => ['label' => 'Staff involved', 'sql' => 'COUNT(DISTINCT mm.employee_id)',                                      'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // JOB VISITS — §3.1 proof-of-visit sessions (attendance_logs).
        // Not the HR register; that is a separate dataset below.
        // ─────────────────────────────────────────────────────────────────────
        $ds['job_visits'] = [
            'label'  => 'Job visits',
            'module' => 'job_visits',
            'blurb'  => 'On-site sessions — GPS in/out, hours on site and whether proof was uploaded.',
            'from'   => 'FROM attendance_logs a
                         LEFT JOIN employees e ON e.id = a.employee_id AND e.tenant_id = a.tenant_id
                         LEFT JOIN tickets   t ON t.id = a.ticket_id   AND t.tenant_id = a.tenant_id
                         LEFT JOIN customers c ON c.id = t.customer_id AND c.tenant_id = a.tenant_id
                         LEFT JOIN hubs      h ON h.id = e.hub_id      AND h.tenant_id = a.tenant_id',
            'tenant_col'  => 'a.tenant_id',
            'date_fields' => [
                'date'          => ['label' => 'Visit date', 'sql' => 'a.date'],
                'check_in_time' => ['label' => 'Checked in', 'sql' => 'a.check_in_time'],
            ],
            'default_date'    => 'date',
            'default_columns' => ['date', 'employee_name', 'ticket_number', 'customer_name', 'check_in_time', 'check_out_time', 'hours_worked', 'proof_state'],
            'fields' => [
                'date'           => ['label' => 'Date',        'sql' => 'a.date',             'type' => 'date', 'group' => false],
                'employee_name'  => ['label' => 'Staff',       'sql' => 'e.name',             'type' => 'text'],
                'staff_role'     => ['label' => 'Role',        'sql' => 'e.staff_role',       'type' => 'enum', 'options' => StaffRole::allKeys()],
                'hub_name'       => ['label' => 'Hub',         'sql' => 'h.name',             'type' => 'text'],
                'ticket_number'  => ['label' => 'Ticket',      'sql' => 't.ticket_number',    'type' => 'text', 'group' => false],
                'ticket_status'  => ['label' => 'Ticket status','sql' => 't.status',          'type' => 'enum', 'options' => self::ticketStatuses()],
                'customer_name'  => ['label' => 'Customer',    'sql' => 'c.name',             'type' => 'text'],
                'customer_area'  => ['label' => 'Area',        'sql' => 'c.area',             'type' => 'text'],
                'location_name'  => ['label' => 'Location',    'sql' => 'a.location_name',    'type' => 'text'],
                'check_in_time'  => ['label' => 'In',          'sql' => 'a.check_in_time',    'type' => 'datetime', 'group' => false],
                'check_out_time' => ['label' => 'Out',         'sql' => 'a.check_out_time',   'type' => 'datetime', 'group' => false],
                'hours_worked'   => ['label' => 'Hours',       'sql' => 'a.hours_worked',     'type' => 'number',   'group' => false],
                'status'         => ['label' => 'Status',      'sql' => 'a.status',           'type' => 'text'],
                'method'         => ['label' => 'Method',      'sql' => 'a.method',           'type' => 'text'],
                // §3.1: an in-person fix is not proven without the photo. A visit
                // with no proof is work nobody can stand behind afterwards.
                'proof_state'    => ['label' => 'Proof',       'sql' => "CASE WHEN a.proof_image_path IS NULL OR a.proof_image_path = '' THEN 'No photo' ELSE 'Photo attached' END", 'type' => 'text'],
                'session_state'  => ['label' => 'Session',     'sql' => "CASE WHEN a.check_out_time IS NULL THEN 'Still open' ELSE 'Closed' END", 'type' => 'text'],
                'month'          => ['label' => 'Month',       'sql' => "DATE_FORMAT(a.date, '%Y-%m')", 'type' => 'text'],
                'weekday'        => ['label' => 'Weekday',     'sql' => 'DAYNAME(a.date)',    'type' => 'text'],
            ],
            'measures' => [
                'count'         => ['label' => 'Visits',        'sql' => 'COUNT(*)',                                                         'type' => 'number'],
                'staff'         => ['label' => 'Staff',         'sql' => 'COUNT(DISTINCT a.employee_id)',                                    'type' => 'number'],
                'days'          => ['label' => 'Days worked',   'sql' => 'COUNT(DISTINCT a.date)',                                           'type' => 'number'],
                'tickets'       => ['label' => 'Tickets visited','sql' => 'COUNT(DISTINCT a.ticket_id)',                                     'type' => 'number'],
                'hours'         => ['label' => 'Hours on site', 'sql' => 'ROUND(SUM(a.hours_worked), 1)',                                     'type' => 'number'],
                'avg_hours'     => ['label' => 'Avg hours',     'sql' => 'ROUND(AVG(a.hours_worked), 2)',                                     'type' => 'number'],
                'no_proof'      => ['label' => 'Without photo', 'sql' => "SUM(CASE WHEN a.proof_image_path IS NULL OR a.proof_image_path = '' THEN 1 ELSE 0 END)", 'type' => 'number'],
                'proof_rate'    => ['label' => 'Proof %',       'sql' => "ROUND(100 * SUM(CASE WHEN a.proof_image_path IS NOT NULL AND a.proof_image_path <> '' THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 1)", 'type' => 'percent'],
                'open_sessions' => ['label' => 'Never closed',  'sql' => 'SUM(CASE WHEN a.check_out_time IS NULL THEN 1 ELSE 0 END)',         'type' => 'number'],
                'visits_per_day'=> ['label' => 'Visits per day','sql' => 'ROUND(COUNT(*) / NULLIF(COUNT(DISTINCT a.date), 0), 2)',            'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // STOCK ISSUES — consumables handed to a technician (v2 §6).
        // ─────────────────────────────────────────────────────────────────────
        $ds['stock_issues'] = [
            'label'  => 'Stock issues',
            'module' => 'stock_issues',
            'blurb'  => 'Material issued to the field — consumed, returned, and what is still outstanding.',
            'from'   => 'FROM stock_issues si
                         LEFT JOIN products  p ON p.id = si.product_id  AND p.tenant_id = si.tenant_id
                         LEFT JOIN employees e ON e.id = si.employee_id AND e.tenant_id = si.tenant_id
                         LEFT JOIN tickets   t ON t.id = si.ticket_id   AND t.tenant_id = si.tenant_id',
            'tenant_col'  => 'si.tenant_id',
            'date_fields' => [
                'issued_at' => ['label' => 'Issued on', 'sql' => 'si.issued_at'],
                'closed_at' => ['label' => 'Closed on', 'sql' => 'si.closed_at'],
            ],
            'default_date'    => 'issued_at',
            'default_columns' => ['issued_at', 'product_name', 'employee_name', 'qty_issued', 'qty_consumed', 'qty_returned', 'state'],
            'fields' => [
                'issued_at'      => ['label' => 'Issued',      'sql' => 'si.issued_at',    'type' => 'datetime', 'group' => false],
                'closed_at'      => ['label' => 'Closed',      'sql' => 'si.closed_at',    'type' => 'datetime', 'group' => false],
                'product_name'   => ['label' => 'Item',        'sql' => 'p.name',          'type' => 'text'],
                'sku'            => ['label' => 'SKU',         'sql' => 'p.sku',           'type' => 'text'],
                'category'       => ['label' => 'Category',    'sql' => 'p.category',      'type' => 'text'],
                'employee_name'  => ['label' => 'Issued to',   'sql' => 'e.name',          'type' => 'text'],
                'staff_role'     => ['label' => 'Role',        'sql' => 'e.staff_role',    'type' => 'enum', 'options' => StaffRole::allKeys()],
                'ticket_number'  => ['label' => 'Ticket',      'sql' => 't.ticket_number', 'type' => 'text', 'group' => false],
                'qty_issued'     => ['label' => 'Issued qty',  'sql' => 'si.qty_issued',   'type' => 'number', 'group' => false],
                'qty_returned'   => ['label' => 'Returned',    'sql' => 'si.qty_returned', 'type' => 'number', 'group' => false],
                'qty_consumed'   => ['label' => 'Consumed',    'sql' => 'si.qty_consumed', 'type' => 'number', 'group' => false],
                'outstanding_qty'=> ['label' => 'Unaccounted', 'sql' => 'ROUND(si.qty_issued - si.qty_returned - si.qty_consumed, 3)', 'type' => 'number', 'group' => false],
                'uom'            => ['label' => 'Unit',        'sql' => 'si.uom',          'type' => 'text'],
                'state'          => ['label' => 'State',       'sql' => "CASE WHEN si.closed_at IS NULL THEN 'Open' ELSE 'Closed' END", 'type' => 'text'],
                'days_open'      => ['label' => 'Days open',   'sql' => 'DATEDIFF(COALESCE(si.closed_at, NOW()), si.issued_at)', 'type' => 'number', 'group' => false],
                'month'          => ['label' => 'Month',       'sql' => "DATE_FORMAT(si.issued_at, '%Y-%m')", 'type' => 'text'],
            ],
            'measures' => [
                'count'            => ['label' => 'Issues',       'sql' => 'COUNT(*)',                                                       'type' => 'number'],
                'open_issues'      => ['label' => 'Still open',   'sql' => 'SUM(CASE WHEN si.closed_at IS NULL THEN 1 ELSE 0 END)',          'type' => 'number'],
                'qty_issued'       => ['label' => 'Qty issued',   'sql' => 'ROUND(SUM(si.qty_issued), 3)',                                   'type' => 'number'],
                'qty_returned'     => ['label' => 'Qty returned', 'sql' => 'ROUND(SUM(si.qty_returned), 3)',                                 'type' => 'number'],
                'qty_consumed'     => ['label' => 'Qty consumed', 'sql' => 'ROUND(SUM(si.qty_consumed), 3)',                                 'type' => 'number'],
                'unaccounted'      => ['label' => 'Unaccounted',  'sql' => 'ROUND(SUM(si.qty_issued - si.qty_returned - si.qty_consumed), 3)','type' => 'number'],
                'consumption_value'=> ['label' => 'Consumed value','sql' => 'ROUND(SUM(si.qty_consumed * COALESCE(p.unit_price, 0)), 2)',     'type' => 'money'],
                'avg_days_open'    => ['label' => 'Avg days open','sql' => 'ROUND(AVG(DATEDIFF(COALESCE(si.closed_at, NOW()), si.issued_at)), 1)', 'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // ASSET PURCHASES — the historical "precious materials" bill register.
        //
        // Closed to new entries: purchases are recorded on a purchase request
        // now (migration 140), which carries the same bill columns plus lines
        // and the approval flow. The dataset stays because the bills already in
        // here are years of real spend, and a GST question about 2024 has to be
        // answerable. New spend is in the `purchase_requests` dataset above.
        // ─────────────────────────────────────────────────────────────────────
        $ds['asset_purchases'] = [
            'label'  => 'Asset purchases',
            'module' => 'asset_purchases',
            'blurb'  => 'Capital and equipment spend — by vendor, by month, with tax split out.',
            'from'   => 'FROM asset_purchases ap',
            'tenant_col'  => 'ap.tenant_id',
            'date_fields' => [
                'purchase_date' => ['label' => 'Purchased on', 'sql' => 'ap.purchase_date'],
                'created_at'    => ['label' => 'Recorded on',  'sql' => 'ap.created_at'],
            ],
            'default_date'    => 'purchase_date',
            'default_columns' => ['purchase_date', 'purchase_code', 'bill_no', 'vendor', 'description', 'quantity', 'amount', 'total'],
            'fields' => [
                'purchase_code' => ['label' => 'Code',        'sql' => 'ap.purchase_code', 'type' => 'text'],
                'purchase_date' => ['label' => 'Date',        'sql' => 'ap.purchase_date', 'type' => 'date', 'group' => false],
                'bill_no'       => ['label' => 'Bill no',     'sql' => 'ap.bill_no',       'type' => 'text', 'group' => false],
                'vendor'        => ['label' => 'Vendor',      'sql' => 'ap.vendor',        'type' => 'text'],
                'description'   => ['label' => 'Description', 'sql' => 'ap.description',   'type' => 'text'],
                'quantity'      => ['label' => 'Qty',         'sql' => 'ap.quantity',      'type' => 'number', 'group' => false],
                'uom'           => ['label' => 'Unit',        'sql' => 'ap.uom',           'type' => 'text'],
                'amount'        => ['label' => 'Taxable',     'sql' => 'ap.amount',        'type' => 'money', 'group' => false],
                'cgst'          => ['label' => 'CGST',        'sql' => 'ap.cgst',          'type' => 'money', 'group' => false],
                'sgst'          => ['label' => 'SGST',        'sql' => 'ap.sgst',          'type' => 'money', 'group' => false],
                'igst'          => ['label' => 'IGST',        'sql' => 'ap.igst',          'type' => 'money', 'group' => false],
                'tax_total'     => ['label' => 'Tax',         'sql' => 'ROUND(ap.cgst + ap.sgst + ap.igst, 2)', 'type' => 'money', 'group' => false],
                'total'         => ['label' => 'Bill total',  'sql' => 'ROUND(ap.amount + ap.cgst + ap.sgst + ap.igst, 2)', 'type' => 'money', 'group' => false],
                'month'         => ['label' => 'Month',       'sql' => "DATE_FORMAT(ap.purchase_date, '%Y-%m')", 'type' => 'text'],
            ],
            'measures' => [
                'count'    => ['label' => 'Bills',    'sql' => 'COUNT(*)',                                            'type' => 'number'],
                'taxable'  => ['label' => 'Taxable',  'sql' => 'ROUND(SUM(ap.amount), 2)',                            'type' => 'money'],
                'tax'      => ['label' => 'Tax',      'sql' => 'ROUND(SUM(ap.cgst + ap.sgst + ap.igst), 2)',          'type' => 'money'],
                'total'    => ['label' => 'Total',    'sql' => 'ROUND(SUM(ap.amount + ap.cgst + ap.sgst + ap.igst), 2)', 'type' => 'money'],
                'avg_bill' => ['label' => 'Avg bill', 'sql' => 'ROUND(AVG(ap.amount + ap.cgst + ap.sgst + ap.igst), 2)', 'type' => 'money'],
                'vendors'  => ['label' => 'Vendors',  'sql' => 'COUNT(DISTINCT ap.vendor)',                           'type' => 'number'],
                'qty'      => ['label' => 'Quantity', 'sql' => 'ROUND(SUM(ap.quantity), 3)',                          'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // EMPLOYEES — the workforce master.
        // ─────────────────────────────────────────────────────────────────────
        $ds['employees'] = [
            'label'  => 'Employees',
            'module' => 'employees',
            'blurb'  => 'Headcount by role and hub, with statutory identifiers and bank details.',
            'from'   => 'FROM employees e
                         LEFT JOIN hubs h ON h.id = e.hub_id AND h.tenant_id = e.tenant_id',
            'tenant_col'  => 'e.tenant_id',
            'date_fields' => [
                'created_at' => ['label' => 'Joined on', 'sql' => 'e.created_at'],
            ],
            'default_date'    => 'created_at',
            'default_columns' => ['name', 'staff_role', 'designation', 'hub_name', 'phone', 'status'],
            'fields' => [
                'name'        => ['label' => 'Name',        'sql' => 'e.name',          'type' => 'text'],
                'phone'       => ['label' => 'Phone',       'sql' => 'e.phone',         'type' => 'text', 'group' => false],
                'email'       => ['label' => 'Email',       'sql' => 'e.email',         'type' => 'text', 'group' => false],
                'staff_role'  => ['label' => 'Role',        'sql' => 'e.staff_role',    'type' => 'enum', 'options' => StaffRole::allKeys()],
                'designation' => ['label' => 'Designation', 'sql' => 'e.designation',   'type' => 'text'],
                'department'  => ['label' => 'Department',  'sql' => 'e.department',    'type' => 'text'],
                'hub_name'    => ['label' => 'Hub',         'sql' => 'h.name',          'type' => 'text'],
                'status'      => ['label' => 'Status',      'sql' => 'e.status',        'type' => 'enum', 'options' => ['active', 'inactive']],
                // The salary fields went with migration 149, which dropped the
                // columns. Migration 145's KYC and bank details take their place
                // — group => false throughout, because grouping a report by
                // somebody's Aadhaar number is not a question anyone has.
                'date_of_birth' => ['label' => 'Date of birth', 'sql' => 'e.date_of_birth', 'type' => 'date', 'group' => false],
                'date_of_joining' => ['label' => 'Date of joining', 'sql' => 'e.date_of_joining', 'type' => 'date', 'group' => false],
                'blood_group'   => ['label' => 'Blood group',   'sql' => 'e.blood_group',   'type' => 'text'],
                'address'       => ['label' => 'Address',       'sql' => 'e.address',       'type' => 'text', 'group' => false],
                'pan_no'        => ['label' => 'PAN',           'sql' => 'e.pan_no',        'type' => 'text', 'group' => false],
                'epf_no'        => ['label' => 'EPF number',    'sql' => 'e.epf_no',        'type' => 'text', 'group' => false],
                'bank_name'     => ['label' => 'Bank',          'sql' => 'e.bank_name',     'type' => 'text'],
                'bank_account_no' => ['label' => 'Account no',  'sql' => 'e.bank_account_no', 'type' => 'text', 'group' => false],
                'bank_ifsc'     => ['label' => 'IFSC',          'sql' => 'e.bank_ifsc',     'type' => 'text', 'group' => false],
                // Aadhaar is deliberately NOT a column here. It is masked
                // everywhere it is drawn, and a report is an export — putting it
                // in one would hand out in a spreadsheet what the screens are
                // careful to hide.
                'created_at'  => ['label' => 'Joined',      'sql' => 'e.created_at',    'type' => 'datetime', 'group' => false],
            ],
            'measures' => [
                'count'        => ['label' => 'Headcount',   'sql' => 'COUNT(*)',                                                            'type' => 'number'],
                'active'       => ['label' => 'Active',      'sql' => "SUM(CASE WHEN e.status = 'active' THEN 1 ELSE 0 END)",                'type' => 'number'],
                'technicians'  => ['label' => 'Technicians', 'sql' => "SUM(CASE WHEN e.staff_role = 'field_technician' THEN 1 ELSE 0 END)",  'type' => 'number'],
                'hubs_covered' => ['label' => 'Hubs covered','sql' => 'COUNT(DISTINCT e.hub_id)',                                            'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // HR ATTENDANCE — the daily register (§3.3 geofence).
        // ─────────────────────────────────────────────────────────────────────
        $ds['hr_attendance'] = [
            'label'  => 'Attendance register',
            'module' => 'hr_attendance',
            'blurb'  => 'The daily register — presence, lateness and whether the clock-in was inside the boundary.',
            'from'   => 'FROM hr_attendance ha
                         LEFT JOIN employees e ON e.id = ha.employee_id AND e.tenant_id = ha.tenant_id
                         LEFT JOIN hubs      h ON h.id = e.hub_id       AND h.tenant_id = ha.tenant_id',
            'tenant_col'  => 'ha.tenant_id',
            'date_fields' => [
                'date' => ['label' => 'Date', 'sql' => 'ha.date'],
            ],
            'default_date'    => 'date',
            'default_columns' => ['date', 'employee_name', 'staff_role', 'status', 'check_in', 'check_out', 'hours_worked', 'late_minutes'],
            'fields' => [
                'date'          => ['label' => 'Date',        'sql' => 'ha.date',           'type' => 'date', 'group' => false],
                'employee_name' => ['label' => 'Employee',    'sql' => 'e.name',            'type' => 'text'],
                'staff_role'    => ['label' => 'Role',        'sql' => 'e.staff_role',      'type' => 'enum', 'options' => StaffRole::allKeys()],
                'department'    => ['label' => 'Department',  'sql' => 'e.department',      'type' => 'text'],
                'hub_name'      => ['label' => 'Hub',         'sql' => 'h.name',            'type' => 'text'],
                'status'        => ['label' => 'Status',      'sql' => 'ha.status',         'type' => 'enum', 'options' => self::HR_STATUSES],
                'check_in'      => ['label' => 'In',          'sql' => 'ha.check_in',       'type' => 'datetime', 'group' => false],
                'check_out'     => ['label' => 'Out',         'sql' => 'ha.check_out',      'type' => 'datetime', 'group' => false],
                'hours_worked'  => ['label' => 'Hours',       'sql' => 'ha.hours_worked',   'type' => 'number', 'group' => false],
                'late_minutes'  => ['label' => 'Late (min)',  'sql' => 'ha.late_minutes',   'type' => 'number', 'group' => false],
                'source'        => ['label' => 'Source',      'sql' => 'ha.source',         'type' => 'text'],
                'boundary_name' => ['label' => 'Boundary',    'sql' => 'ha.boundary_name',  'type' => 'text'],
                'geofence_state'=> ['label' => 'Geofence',    'sql' => "CASE WHEN ha.check_in_within IS NULL THEN 'Not checked' WHEN ha.check_in_within = 1 THEN 'Inside' ELSE 'OUTSIDE' END", 'type' => 'text'],
                'month'         => ['label' => 'Month',       'sql' => "DATE_FORMAT(ha.date, '%Y-%m')", 'type' => 'text'],
                'weekday'       => ['label' => 'Weekday',     'sql' => 'DAYNAME(ha.date)',  'type' => 'text'],
            ],
            'measures' => [
                'count'           => ['label' => 'Records',      'sql' => 'COUNT(*)',                                                          'type' => 'number'],
                'present'         => ['label' => 'Present',      'sql' => "SUM(CASE WHEN ha.status = 'present' THEN 1 ELSE 0 END)",            'type' => 'number'],
                'absent'          => ['label' => 'Absent',       'sql' => "SUM(CASE WHEN ha.status = 'absent' THEN 1 ELSE 0 END)",             'type' => 'number'],
                'half_day'        => ['label' => 'Half day',     'sql' => "SUM(CASE WHEN ha.status = 'half_day' THEN 1 ELSE 0 END)",           'type' => 'number'],
                'leave'           => ['label' => 'Leave',        'sql' => "SUM(CASE WHEN ha.status = 'leave' THEN 1 ELSE 0 END)",              'type' => 'number'],
                'attendance_rate' => ['label' => 'Present %',    'sql' => "ROUND(100 * SUM(CASE WHEN ha.status = 'present' THEN 1 ELSE 0 END) / NULLIF(SUM(CASE WHEN ha.status IN ('present','absent','half_day','leave') THEN 1 ELSE 0 END), 0), 1)", 'type' => 'percent'],
                'hours'           => ['label' => 'Hours',        'sql' => 'ROUND(SUM(ha.hours_worked), 1)',                                     'type' => 'number'],
                'avg_hours'       => ['label' => 'Avg hours',    'sql' => 'ROUND(AVG(ha.hours_worked), 2)',                                     'type' => 'number'],
                'late_days'       => ['label' => 'Late days',    'sql' => 'SUM(CASE WHEN ha.late_minutes > 0 THEN 1 ELSE 0 END)',               'type' => 'number'],
                'late_minutes'    => ['label' => 'Late minutes', 'sql' => 'SUM(ha.late_minutes)',                                               'type' => 'number'],
                'outside_boundary'=> ['label' => 'Outside fence','sql' => 'SUM(CASE WHEN ha.check_in_within = 0 THEN 1 ELSE 0 END)',            'type' => 'number'],
                'employees'       => ['label' => 'Employees',    'sql' => 'COUNT(DISTINCT ha.employee_id)',                                     'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // PATROL VISITS — v2 §9.5 hub monitoring.
        // ─────────────────────────────────────────────────────────────────────
        $ds['patrol_visits'] = [
            'label'  => 'Patrol findings',
            'module' => 'patrols',
            'blurb'  => 'What each patrol found at each hub — condition, coverage, and hubs never reached.',
            'from'   => 'FROM patrol_day_visits pv
                         JOIN      patrol_days pd ON pd.id = pv.patrol_day_id AND pd.tenant_id = pv.tenant_id
                         LEFT JOIN hubs        h  ON h.id  = pv.hub_id        AND h.tenant_id  = pv.tenant_id
                         LEFT JOIN employees   e  ON e.id  = pd.led_by        AND e.tenant_id  = pv.tenant_id',
            'tenant_col'  => 'pv.tenant_id',
            'date_fields' => [
                'patrol_date' => ['label' => 'Patrol date', 'sql' => 'pd.patrol_date'],
                'visited_at'  => ['label' => 'Visited at',  'sql' => 'pv.visited_at'],
            ],
            'default_date'    => 'patrol_date',
            'default_columns' => ['patrol_date', 'title', 'hub_name', 'hub_condition', 'visit_state', 'findings', 'led_by'],
            'fields' => [
                'patrol_date'   => ['label' => 'Patrol date',   'sql' => 'pd.patrol_date',   'type' => 'date', 'group' => false],
                'title'         => ['label' => 'Patrol',        'sql' => 'pd.title',         'type' => 'text'],
                'patrol_status' => ['label' => 'Patrol status', 'sql' => 'pd.status',        'type' => 'enum', 'options' => Mptv::PATROL_STATUSES],
                'led_by'        => ['label' => 'Led by',        'sql' => 'e.name',           'type' => 'text'],
                'hub_name'      => ['label' => 'Hub',           'sql' => 'h.name',           'type' => 'text'],
                'hub_area'      => ['label' => 'Area',          'sql' => 'h.area',           'type' => 'text'],
                'hub_district'  => ['label' => 'District',      'sql' => 'h.district',       'type' => 'text'],
                'visited_at'    => ['label' => 'Visited at',    'sql' => 'pv.visited_at',    'type' => 'datetime', 'group' => false],
                'hub_condition' => ['label' => 'Condition',     'sql' => 'pv.hub_condition', 'type' => 'enum', 'options' => Mptv::PATROL_CONDITIONS],
                'findings'      => ['label' => 'Findings',      'sql' => 'pv.findings',      'type' => 'text', 'group' => false],
                'visit_state'   => ['label' => 'Reached',       'sql' => "CASE WHEN pv.visited_at IS NULL THEN 'Not reached' ELSE 'Visited' END", 'type' => 'text'],
                'month'         => ['label' => 'Month',         'sql' => "DATE_FORMAT(pd.patrol_date, '%Y-%m')", 'type' => 'text'],
            ],
            'measures' => [
                'count'         => ['label' => 'Planned visits', 'sql' => 'COUNT(*)',                                                      'type' => 'number'],
                'reached'       => ['label' => 'Reached',        'sql' => 'SUM(CASE WHEN pv.visited_at IS NOT NULL THEN 1 ELSE 0 END)',    'type' => 'number'],
                'not_reached'   => ['label' => 'Not reached',    'sql' => 'SUM(CASE WHEN pv.visited_at IS NULL THEN 1 ELSE 0 END)',        'type' => 'number'],
                'coverage_rate' => ['label' => 'Coverage %',     'sql' => 'ROUND(100 * SUM(CASE WHEN pv.visited_at IS NOT NULL THEN 1 ELSE 0 END) / NULLIF(COUNT(*), 0), 1)', 'type' => 'percent'],
                'attention'     => ['label' => 'Needs attention','sql' => "SUM(CASE WHEN pv.hub_condition = 'attention' THEN 1 ELSE 0 END)", 'type' => 'number'],
                'critical'      => ['label' => 'Critical',       'sql' => "SUM(CASE WHEN pv.hub_condition = 'critical' THEN 1 ELSE 0 END)",  'type' => 'number'],
                'hubs'          => ['label' => 'Hubs',           'sql' => 'COUNT(DISTINCT pv.hub_id)',                                       'type' => 'number'],
                'patrols'       => ['label' => 'Patrols',        'sql' => 'COUNT(DISTINCT pv.patrol_day_id)',                                'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // PURCHASE REQUESTS — the §6.8 procurement pipeline.
        // Uses the migration-105 shape: `id` + `pr_number`, items keyed on
        // purchase_request_items.purchase_request_id.
        // ─────────────────────────────────────────────────────────────────────
        $ds['purchase_requests'] = [
            'label'  => 'Purchase requests',
            'module' => 'purchase_requests',
            'blurb'  => 'The procurement pipeline — what was asked for, by whom, what it cost, and how long it sat there.',
            'from'   => 'FROM purchase_requests pr
                         LEFT JOIN employees e ON e.id = pr.requested_by AND e.tenant_id = pr.tenant_id',
            'tenant_col'  => 'pr.tenant_id',
            'date_fields' => [
                'request_date' => ['label' => 'Requested on', 'sql' => 'pr.request_date'],
                'created_at'   => ['label' => 'Logged on',    'sql' => 'pr.created_at'],
            ],
            'default_date'    => 'request_date',
            'default_columns' => ['pr_number', 'request_date', 'bill_no', 'requested_by', 'status', 'item_count', 'estimated_total', 'days_open'],
            'fields' => [
                'pr_number'    => ['label' => 'PR number',    'sql' => 'pr.pr_number',    'type' => 'text'],
                'request_date' => ['label' => 'Requested',    'sql' => 'pr.request_date', 'type' => 'date', 'group' => false],
                // Migration 140 — the supplier bill these goods came in against.
                'bill_no'      => ['label' => 'Bill no',      'sql' => 'pr.bill_no',      'type' => 'text', 'group' => false],
                'requested_by' => ['label' => 'Requested by', 'sql' => 'e.name',          'type' => 'text'],
                'staff_role'   => ['label' => 'Role',         'sql' => 'e.staff_role',    'type' => 'enum', 'options' => StaffRole::allKeys()],
                'status'       => ['label' => 'Status',       'sql' => 'pr.status',       'type' => 'enum', 'options' => Mptv::PR_STATUSES],
                'notes'        => ['label' => 'Notes',        'sql' => 'pr.notes',        'type' => 'text', 'group' => false],
                'created_at'   => ['label' => 'Logged',       'sql' => 'pr.created_at',   'type' => 'datetime', 'group' => false],
                'item_count'   => ['label' => 'Items',        'sql' => '(SELECT COUNT(*) FROM purchase_request_items i WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id)', 'type' => 'number', 'group' => false],
                'estimated_total' => ['label' => 'Total value', 'sql' => '(SELECT ROUND(COALESCE(SUM(i.amount + i.cgst + i.sgst + i.igst), 0), 2) FROM purchase_request_items i WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id)', 'type' => 'money', 'group' => false],
                'taxable_total'   => ['label' => 'Taxable',     'sql' => '(SELECT ROUND(COALESCE(SUM(i.amount), 0), 2) FROM purchase_request_items i WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id)', 'type' => 'money', 'group' => false],
                'tax_total'       => ['label' => 'Tax',         'sql' => '(SELECT ROUND(COALESCE(SUM(i.cgst + i.sgst + i.igst), 0), 2) FROM purchase_request_items i WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id)', 'type' => 'money', 'group' => false],
                'days_open'    => ['label' => 'Days open',    'sql' => "CASE WHEN pr.status IN ('purchased','rejected') THEN NULL ELSE DATEDIFF(CURDATE(), pr.request_date) END", 'type' => 'number', 'group' => false],
                'month'        => ['label' => 'Month',        'sql' => "DATE_FORMAT(pr.request_date, '%Y-%m')", 'type' => 'text'],
            ],
            'measures' => [
                'count'      => ['label' => 'Requests',   'sql' => 'COUNT(*)',                                                    'type' => 'number'],
                'open'       => ['label' => 'Open',       'sql' => "SUM(CASE WHEN pr.status NOT IN ('purchased','rejected') THEN 1 ELSE 0 END)", 'type' => 'number'],
                'approved'   => ['label' => 'Approved',   'sql' => "SUM(CASE WHEN pr.status = 'approved' THEN 1 ELSE 0 END)",     'type' => 'number'],
                'purchased'  => ['label' => 'Purchased',  'sql' => "SUM(CASE WHEN pr.status = 'purchased' THEN 1 ELSE 0 END)",    'type' => 'number'],
                'rejected'   => ['label' => 'Rejected',   'sql' => "SUM(CASE WHEN pr.status = 'rejected' THEN 1 ELSE 0 END)",     'type' => 'number'],
                'estimated'  => ['label' => 'Total value', 'sql' => 'ROUND(SUM((SELECT COALESCE(SUM(i.amount + i.cgst + i.sgst + i.igst), 0) FROM purchase_request_items i WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id)), 2)', 'type' => 'money'],
                'taxable'    => ['label' => 'Taxable',     'sql' => 'ROUND(SUM((SELECT COALESCE(SUM(i.amount), 0) FROM purchase_request_items i WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id)), 2)', 'type' => 'money'],
                'tax'        => ['label' => 'Tax',         'sql' => 'ROUND(SUM((SELECT COALESCE(SUM(i.cgst + i.sgst + i.igst), 0) FROM purchase_request_items i WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id)), 2)', 'type' => 'money'],
                'avg_days_open' => ['label' => 'Avg days open', 'sql' => "ROUND(AVG(CASE WHEN pr.status NOT IN ('purchased','rejected') THEN DATEDIFF(CURDATE(), pr.request_date) END), 1)", 'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // SALES — what went out to operators, and what was collected for it.
        //
        // ONE ROW PER SALE LINE, which is the grain the four reports the desk
        // asked for all need:
        //
        //   daily          group by `sold_on`
        //   monthly        group by `month`
        //   customer-wise  group by `operator_name`
        //   price-wise     group by `price_band`, or by `unit_price` itself
        //
        // A sale-level grain could not answer the last two without lying: a
        // sale carrying a box at 4,720 and cable at 23.60 has no single price,
        // and grouping it under one would put the whole sale in one band.
        //
        // ## The count that is not COUNT(*)
        //
        // At this grain COUNT(*) is LINES, not sales — a three-line sale is
        // three rows. `count` is therefore COUNT(DISTINCT s.id) and `lines` is
        // the row count, and both are offered because "we made 40 sales" and
        // "we shipped 95 things" are different sentences.
        //
        // ## Money collected is apportioned, and says so
        //
        // Payments are taken against the SALE, not against a line (migration
        // 159). Joining them at this grain would multiply, so they are
        // pre-aggregated per sale and then split across that sale's lines in
        // proportion to each line's value. That sums correctly at every
        // grouping — by day, by operator, by price band — which a raw join
        // does not. The label says "apportioned" because the split is an
        // allocation, not a fact about the line.
        // ─────────────────────────────────────────────────────────────────────
        /*
         * Registered only when its tables are there.
         *
         * Every other dataset in this file assumes its schema — and can,
         * because those tables have existed for versions. `mptv_sales` (147)
         * and `mptv_sale_payments` (159) are recent enough that a build can
         * reach a database that has not caught up, and an unknown table is a
         * 500 on the whole Reports page rather than one missing entry in a
         * list. The payments half degrades on its own: without it the dataset
         * still reports what was SOLD, and only the collected figures read as
         * zero.
         */
        if (self::tableExists('mptv_sales')) {
        $paymentsJoin = self::tableExists('mptv_sale_payments')
            ? "SELECT pp.sale_id, SUM(pp.amount) AS paid
                 FROM mptv_sale_payments pp
                GROUP BY pp.sale_id"
            // An empty stand-in with the same shape, so every LEFT JOIN below
            // still resolves and `collected` comes back as 0 rather than the
            // page coming back as an error.
            : "SELECT NULL AS sale_id, 0 AS paid FROM DUAL WHERE 1 = 0";
        $hasSaleDiscount = self::columnExists('mptv_sales', 'discount_amount');
        $hasSaleLineGst  = self::columnExists('mptv_sale_items', 'gst_rate');
        $saleNetTotal = $hasSaleDiscount
            ? 'GREATEST(COALESCE(tot.sale_total, 0) - COALESCE(s.discount_amount, 0), 0)'
            : 'COALESCE(tot.sale_total, 0)';
        $lineGross = '(li.quantity * li.unit_price)';
        $lineDiscount = $hasSaleDiscount
            ? '(COALESCE(s.discount_amount, 0) * ' . $lineGross . ' / NULLIF(tot.sale_total, 0))'
            : '0';
        $lineNet = '(' . $lineGross . ' - ' . $lineDiscount . ')';

        $ds['sales'] = [
            'label'  => 'Sales',
            'module' => 'sales',
            'blurb'  => 'Boxes, ONTs and material sold to operators — by day, by month, by operator and by price.',
            'from'   => "FROM mptv_sale_items li
                         JOIN mptv_sales s ON s.id = li.sale_id
                         LEFT JOIN operators o ON o.id = s.operator_id AND o.tenant_id = s.tenant_id
                         LEFT JOIN hubs      h ON h.id = o.hub_id      AND h.tenant_id = o.tenant_id
                         LEFT JOIN machines  m ON m.id = li.unit_id    AND m.tenant_id = s.tenant_id
                         LEFT JOIN products  p ON p.id = li.product_id AND p.tenant_id = s.tenant_id

                         /* Payments, and the sale total to split them by. Both
                            pre-aggregated per sale so neither multiplies the
                            lines; the apportionment happens in the measures. */
                         LEFT JOIN ($paymentsJoin) pay
                           ON pay.sale_id = s.id
                         LEFT JOIN (SELECT li2.sale_id,
                                           SUM(li2.quantity * li2.unit_price) AS sale_total
                                      FROM mptv_sale_items li2
                                     GROUP BY li2.sale_id) tot
                           ON tot.sale_id = s.id",
            'tenant_col'  => 's.tenant_id',
            'date_fields' => [
                'sold_on'    => ['label' => 'Sold on',  'sql' => 's.sold_on'],
                'created_at' => ['label' => 'Recorded', 'sql' => 's.created_at'],
            ],
            'default_date'    => 'sold_on',
            'default_columns' => array_values(array_filter([
                'sold_on', 'sale_code', $hasSaleDiscount ? 'bill_number' : null,
                'operator_name', 'item', 'quantity', 'unit_price',
                $hasSaleLineGst ? 'gst_rate' : null,
                $hasSaleDiscount ? 'discount' : null,
                $hasSaleLineGst ? 'gst_amount' : null,
                'net_value', 'payment_state',
            ])),
            'fields' => [
                // ── when ──────────────────────────────────────────────────────
                'sold_on'    => ['label' => 'Sold on',   'sql' => 's.sold_on',                        'type' => 'date'],
                // Text, not date: '2026-08' is a month, and rendering it as the
                // 1st would claim a precision it does not have. YYYY-MM still
                // sorts chronologically.
                'month'      => ['label' => 'Month',     'sql' => "DATE_FORMAT(s.sold_on, '%Y-%m')",  'type' => 'text'],
                'year'       => ['label' => 'Year',      'sql' => 'YEAR(s.sold_on)',                  'type' => 'number'],
                'weekday'    => ['label' => 'Weekday',   'sql' => "DATE_FORMAT(s.sold_on, '%w %W')",  'type' => 'text'],

                // ── who ───────────────────────────────────────────────────────
                'operator_name' => ['label' => 'Operator',      'sql' => 'o.name',          'type' => 'text'],
                'operator_code' => ['label' => 'Operator code', 'sql' => 'o.operator_code', 'type' => 'text'],
                'operator_area' => ['label' => 'Area',          'sql' => 'o.area',          'type' => 'text'],
                'hub_name'      => ['label' => 'Hub',           'sql' => 'h.name',          'type' => 'text'],
                'district'      => ['label' => 'District',      'sql' => 'h.district',      'type' => 'text'],

                // ── what ──────────────────────────────────────────────────────
                // One column that reads for both halves of a sale. A serialised
                // line has no catalogue row and a catalogue line has no unit, so
                // neither name alone can head this column.
                'item'       => ['label' => 'Item',      'type' => 'text',
                                 'sql'   => "COALESCE(NULLIF(p.name, ''), NULLIF(m.item_type, ''), m.model, m.machine_id, 'Unknown')"],
                'kind'       => ['label' => 'Sold as',   'type' => 'text',
                                 'sql'   => "CASE WHEN li.unit_id IS NOT NULL THEN 'Numbered unit' ELSE 'Measured item' END"],
                'sku'        => ['label' => 'SKU',       'sql' => 'p.sku',        'type' => 'text'],
                'category'   => ['label' => 'Category',  'sql' => 'p.category',   'type' => 'text'],
                'item_type'  => ['label' => 'Unit type', 'sql' => 'm.item_type',  'type' => 'text'],
                'unit_code'  => ['label' => 'Unit',      'sql' => 'm.machine_id', 'type' => 'text', 'group' => false],
                'serial_no'  => ['label' => 'Serial',    'sql' => 'm.serial_no',  'type' => 'text', 'group' => false],

                // ── the sale ──────────────────────────────────────────────────
                'sale_code'    => ['label' => 'Sale',    'sql' => 's.sale_code',    'type' => 'text', 'group' => false],
                'status'       => ['label' => 'Status',  'sql' => 's.status',       'type' => 'enum', 'options' => ['confirmed', 'void']],
                'payment_mode' => ['label' => 'Terms',   'sql' => 's.payment_mode', 'type' => 'enum', 'options' => Mptv::SALE_PAYMENT_MODES],
                'payment_state' => [
                    'label' => 'Paid state',
                    'type'  => 'text',
                    // The same three words the Sales page puts on a badge, so a
                    // report and the screen it came from cannot disagree.
                    'sql'   => "CASE
                                  WHEN s.status = 'void'                                        THEN '3 Void'
                                  WHEN COALESCE(pay.paid, 0) >= $saleNetTotal                   THEN '0 Paid'
                                  WHEN COALESCE(pay.paid, 0) > 0                                THEN '1 Part paid'
                                  ELSE '2 Unpaid' END",
                ],

                // ── the money on this line ────────────────────────────────────
                'quantity'   => ['label' => 'Qty',        'sql' => 'li.quantity',   'type' => 'number', 'group' => false],
                'unit_price' => ['label' => 'Rate',       'sql' => 'li.unit_price', 'type' => 'money',  'group' => false],
                'value'      => ['label' => 'Value',      'type' => 'money', 'group' => false,
                                 'sql'   => 'ROUND(li.quantity * li.unit_price, 2)'],
                'net_value'  => ['label' => 'Net value',  'type' => 'money', 'group' => false,
                                 'sql'   => 'ROUND(' . $lineNet . ', 2)'],
                // Price-wise reporting, as a band rather than as 400 distinct
                // rates. The numeric prefix is what keeps the bands in order
                // once they are sorted as text.
                'price_band' => [
                    'label' => 'Price band',
                    'type'  => 'text',
                    'sql'   => "CASE
                                  WHEN li.unit_price <= 0     THEN '9 Free or unpriced'
                                  WHEN li.unit_price < 500    THEN '0 Under 500'
                                  WHEN li.unit_price < 1000   THEN '1 500-999'
                                  WHEN li.unit_price < 2500   THEN '2 1,000-2,499'
                                  WHEN li.unit_price < 5000   THEN '3 2,500-4,999'
                                  ELSE '4 5,000+' END",
                ],
            ] + ($hasSaleDiscount ? [
                'bill_number' => ['label' => 'Bill number', 'type' => 'text', 'group' => false,
                                  'sql' => 's.bill_number'],
                'discount' => ['label' => 'Discount (apportioned)', 'type' => 'money', 'group' => false,
                               'sql' => 'ROUND(' . $lineDiscount . ', 2)'],
            ] : []) + ($hasSaleLineGst ? [
                'gst_rate' => ['label' => 'GST %', 'type' => 'number', 'group' => false,
                               'sql' => 'li.gst_rate'],
                'gst_amount' => ['label' => 'GST included', 'type' => 'money', 'group' => false,
                                 'sql' => 'ROUND(' . $lineNet . ' - (' . $lineNet . ' / (1 + COALESCE(li.gst_rate, 0) / 100)), 2)'],
            ] : []) + (self::columnExists('products', 'hsn_code') ? [
                // Offered only once migration 160 has added the columns —
                // referencing them earlier is a 500, not a blank column.
                'hsn_code' => ['label' => 'HSN', 'type' => 'text',
                               'sql'   => "COALESCE(NULLIF(m.hsn_code, ''), NULLIF(p.hsn_code, ''), '')"],
            ] : []),
            'measures' => [
                // COUNT(*) is LINES at this grain. A three-line sale is three
                // rows, so counting sales has to be DISTINCT or every daily
                // total is inflated by however many things were on each docket.
                'count'      => ['label' => 'Sales',       'sql' => 'COUNT(DISTINCT s.id)', 'type' => 'number'],
                'lines'      => ['label' => 'Lines',       'sql' => 'COUNT(*)',             'type' => 'number'],
                'operators'  => ['label' => 'Operators',   'sql' => 'COUNT(DISTINCT s.operator_id)', 'type' => 'number'],
                'units_sold' => ['label' => 'Units sold',  'type' => 'number',
                                 'sql'   => 'SUM(CASE WHEN li.unit_id IS NOT NULL THEN 1 ELSE 0 END)'],
                'quantity'   => ['label' => 'Quantity',    'sql' => 'ROUND(SUM(li.quantity), 3)', 'type' => 'number'],
                'value'      => ['label' => 'Net value',   'type' => 'money',
                                 'sql'   => 'ROUND(SUM(' . $lineNet . '), 2)'],
                'discount'   => ['label' => 'Discount',    'type' => 'money',
                                 'sql'   => 'ROUND(SUM(' . $lineDiscount . '), 2)'],
                'gst_amount' => ['label' => 'GST included','type' => 'money',
                                 'sql'   => $hasSaleLineGst
                                     ? 'ROUND(SUM(' . $lineNet . ' - (' . $lineNet . ' / (1 + COALESCE(li.gst_rate, 0) / 100))), 2)'
                                     : '0'],
                // A weighted average, not an average of rates: five metres of
                // cable and one box should not pull the mean equally.
                'avg_price'  => ['label' => 'Avg rate',    'type' => 'money',
                                 'sql'   => 'ROUND(SUM(li.quantity * li.unit_price) / NULLIF(SUM(li.quantity), 0), 2)'],
                'max_price'  => ['label' => 'Highest rate','sql' => 'ROUND(MAX(li.unit_price), 2)', 'type' => 'money'],

                // Apportioned across the sale's lines in proportion to value —
                // see the note above the dataset. Sums correctly at every
                // grouping, which a raw join to the payments would not.
                'collected'  => ['label' => 'Collected (apportioned)', 'type' => 'money',
                                 'sql'   => 'ROUND(SUM(COALESCE(pay.paid, 0)
                                                       * (li.quantity * li.unit_price)
                                                       / NULLIF(tot.sale_total, 0)), 2)'],
                'outstanding' => ['label' => 'Still owed (apportioned)', 'type' => 'money',
                                 'sql'   => "ROUND(SUM(CASE WHEN s.status IN ('draft','void') THEN 0 ELSE "
                                            . $lineNet
                                            . " - COALESCE(pay.paid, 0)
                                                  * (li.quantity * li.unit_price)
                                                  / NULLIF(tot.sale_total, 0)
                                                END), 2)"],
                'voided'     => ['label' => 'Voided lines', 'type' => 'number',
                                 'sql'   => "SUM(CASE WHEN s.status = 'void' THEN 1 ELSE 0 END)"],
            ],
        ];
        }

        // ─────────────────────────────────────────────────────────────────────
        // PRODUCTS — the sales-item master and stock on hand.
        // ─────────────────────────────────────────────────────────────────────
        $ds['products'] = [
            'label'  => 'Sales items',
            'module' => 'products',
            'blurb'  => 'The item master — stock on hand, value, and what has run out.',
            'from'   => 'FROM products p',
            'tenant_col'  => 'p.tenant_id',
            'date_fields' => [
                'created_at' => ['label' => 'Added on', 'sql' => 'p.created_at'],
            ],
            'default_date'    => 'created_at',
            'default_columns' => ['name', 'sku', 'category', 'unit', 'unit_price', 'stock_qty', 'stock_value', 'stock_state'],
            'fields' => [
                'name'          => ['label' => 'Item',       'sql' => 'p.name',          'type' => 'text'],
                'sku'           => ['label' => 'SKU',        'sql' => 'p.sku',           'type' => 'text'],
                'category'      => ['label' => 'Category',   'sql' => 'p.category',      'type' => 'text'],
                'unit'          => ['label' => 'Unit',       'sql' => 'p.unit',          'type' => 'text'],
                'unit_price'    => ['label' => 'Unit price', 'sql' => 'p.unit_price',    'type' => 'money',  'group' => false],
                'stock_qty'     => ['label' => 'On hand',    'sql' => 'p.stock_qty',     'type' => 'number', 'group' => false],
                'stock_value'   => ['label' => 'Stock value','sql' => 'ROUND(p.stock_qty * p.unit_price, 2)', 'type' => 'money', 'group' => false],
                'is_active'     => ['label' => 'Active',     'sql' => 'p.is_active',     'type' => 'bool'],
                'is_serialised' => ['label' => 'Serialised', 'sql' => 'p.is_serialised', 'type' => 'bool'],
                'stock_state'   => ['label' => 'Stock state','sql' => "CASE WHEN p.stock_qty <= 0 THEN '0 Out of stock' WHEN p.stock_qty < 10 THEN '1 Low' ELSE '2 In stock' END", 'type' => 'text'],
                'created_at'    => ['label' => 'Added',      'sql' => 'p.created_at',    'type' => 'datetime', 'group' => false],
            ],
            'measures' => [
                'count'        => ['label' => 'Items',        'sql' => 'COUNT(*)',                                                 'type' => 'number'],
                'active'       => ['label' => 'Active',       'sql' => 'SUM(CASE WHEN p.is_active = 1 THEN 1 ELSE 0 END)',         'type' => 'number'],
                'stock_qty'    => ['label' => 'On hand',      'sql' => 'SUM(p.stock_qty)',                                         'type' => 'number'],
                'stock_value'  => ['label' => 'Stock value',  'sql' => 'ROUND(SUM(p.stock_qty * p.unit_price), 2)',                'type' => 'money'],
                'out_of_stock' => ['label' => 'Out of stock', 'sql' => 'SUM(CASE WHEN p.stock_qty <= 0 THEN 1 ELSE 0 END)',        'type' => 'number'],
                'low_stock'    => ['label' => 'Low stock',    'sql' => 'SUM(CASE WHEN p.stock_qty > 0 AND p.stock_qty < 10 THEN 1 ELSE 0 END)', 'type' => 'number'],
            ],
        ];


        // ─────────────────────────────────────────────────────────────────────
        // TRUNK LINKS — the backbone runs between hubs. A fault is raised
        // against a trunk exactly as it is against an operator, so a run's own
        // length and state are worth reporting on.
        //
        // Governed by `hubs`, matching StaffAccess's own mapping for
        // /admin/mptv-trunk-links: Reports must not open what the page shuts.
        // ─────────────────────────────────────────────────────────────────────
        $ds['trunk_links'] = [
            'label'  => 'Trunk links',
            'module' => 'hubs',
            'blurb'  => 'The fibre backbone between hubs — length, type, and which runs are down.',
            'from'   => 'FROM mptv_trunk_links tl
                         LEFT JOIN hubs fh ON fh.id = tl.from_hub_id AND fh.tenant_id = tl.tenant_id
                         LEFT JOIN hubs th ON th.id = tl.to_hub_id   AND th.tenant_id = tl.tenant_id',
            'tenant_col'  => 'tl.tenant_id',
            'date_fields' => [
                'created_at' => ['label' => 'Added on', 'sql' => 'tl.created_at'],
            ],
            'default_date'    => 'created_at',
            'default_columns' => ['link_code', 'name', 'from_hub', 'to_hub', 'fibre_type', 'length_km', 'status'],
            'fields' => [
                'link_code'  => ['label' => 'Code',        'sql' => 'tl.link_code',  'type' => 'text'],
                'name'       => ['label' => 'Trunk link',  'sql' => 'tl.name',       'type' => 'text'],
                'from_hub'   => ['label' => 'From hub',    'sql' => 'fh.name',       'type' => 'text'],
                'to_hub'     => ['label' => 'To hub',      'sql' => 'th.name',       'type' => 'text'],
                'from_area'  => ['label' => 'From area',   'sql' => 'fh.area',       'type' => 'text'],
                'to_area'    => ['label' => 'To area',     'sql' => 'th.area',       'type' => 'text'],
                'district'   => ['label' => 'District',    'sql' => 'fh.district',   'type' => 'text'],
                'fibre_type' => ['label' => 'Fibre',       'sql' => 'tl.fibre_type', 'type' => 'text'],
                'length_km'  => ['label' => 'Length (km)', 'sql' => 'tl.length_km',  'type' => 'number', 'group' => false],
                'status'     => ['label' => 'Status',      'sql' => 'tl.status',     'type' => 'enum', 'options' => ['active', 'inactive']],
                'notes'      => ['label' => 'Notes',       'sql' => 'tl.notes',      'type' => 'text', 'group' => false],
                'created_at' => ['label' => 'Added',       'sql' => 'tl.created_at', 'type' => 'datetime', 'group' => false],
            ],
            'measures' => [
                'count'       => ['label' => 'Trunk links', 'sql' => 'COUNT(*)',                                              'type' => 'number'],
                'active'      => ['label' => 'Active',      'sql' => "SUM(CASE WHEN tl.status = 'active' THEN 1 ELSE 0 END)", 'type' => 'number'],
                'total_km'    => ['label' => 'Total km',    'sql' => 'ROUND(SUM(tl.length_km), 2)',                           'type' => 'number'],
                'avg_km'      => ['label' => 'Average km',  'sql' => 'ROUND(AVG(tl.length_km), 2)',                           'type' => 'number'],
                'hubs_linked' => ['label' => 'Hubs linked', 'sql' => 'COUNT(DISTINCT tl.from_hub_id)',                        'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // VENDORS — who MP TV buys from. Governed by `purchase_requests`, the
        // only module the vendor list is ever used from.
        // ─────────────────────────────────────────────────────────────────────
        $ds['vendors'] = [
            'label'  => 'Vendors',
            'module' => 'purchase_requests',
            'blurb'  => 'The supplier master — where they are, their terms, and how much credit they allow.',
            'from'   => 'FROM mptv_vendors v',
            'tenant_col'  => 'v.tenant_id',
            'date_fields' => [
                'created_at' => ['label' => 'Added on', 'sql' => 'v.created_at'],
            ],
            'default_date'    => 'created_at',
            'default_columns' => ['vendor_code', 'name', 'contact_person', 'phone', 'city', 'payment_terms', 'status'],
            'fields' => [
                'vendor_code'    => ['label' => 'Code',          'sql' => 'v.vendor_code',    'type' => 'text'],
                'name'           => ['label' => 'Vendor',        'sql' => 'v.name',           'type' => 'text'],
                'contact_person' => ['label' => 'Contact',       'sql' => 'v.contact_person', 'type' => 'text'],
                'phone'          => ['label' => 'Phone',         'sql' => 'v.phone',          'type' => 'text', 'group' => false],
                'email'          => ['label' => 'Email',         'sql' => 'v.email',          'type' => 'text', 'group' => false],
                'gstin'          => ['label' => 'GSTIN',         'sql' => 'v.gstin',          'type' => 'text', 'group' => false],
                'city'           => ['label' => 'City',          'sql' => 'v.city',           'type' => 'text'],
                'district'       => ['label' => 'District',      'sql' => 'v.district',       'type' => 'text'],
                'state'          => ['label' => 'State',         'sql' => 'v.state',          'type' => 'text'],
                'payment_terms'  => ['label' => 'Payment terms', 'sql' => 'v.payment_terms',  'type' => 'text'],
                'credit_limit'   => ['label' => 'Credit limit',  'sql' => 'v.credit_limit',   'type' => 'money', 'group' => false],
                'status'         => ['label' => 'Status',        'sql' => 'v.status',         'type' => 'enum', 'options' => ['active', 'inactive']],
                'created_at'     => ['label' => 'Added',         'sql' => 'v.created_at',     'type' => 'datetime', 'group' => false],
            ],
            'measures' => [
                'count'        => ['label' => 'Vendors',      'sql' => 'COUNT(*)',                                             'type' => 'number'],
                'active'       => ['label' => 'Active',       'sql' => "SUM(CASE WHEN v.status = 'active' THEN 1 ELSE 0 END)", 'type' => 'number'],
                'with_gstin'   => ['label' => 'With GSTIN',   'sql' => "SUM(CASE WHEN v.gstin <> '' THEN 1 ELSE 0 END)",       'type' => 'number'],
                'credit_limit' => ['label' => 'Credit limit', 'sql' => 'ROUND(SUM(v.credit_limit), 2)',                        'type' => 'money'],
                'cities'       => ['label' => 'Cities',       'sql' => 'COUNT(DISTINCT v.city)',                               'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // VEHICLES — what MP TV drives.
        //
        // The expiry dates are the point of this one. An insurance or fitness
        // certificate that has lapsed is the report somebody needs BEFORE the
        // vehicle is stopped at a check post, so both are date fields (report on
        // "expiring this month") as well as columns.
        // ─────────────────────────────────────────────────────────────────────
        $ds['vehicles'] = [
            'label'  => 'Vehicles',
            'module' => 'vehicles',
            'blurb'  => 'The fleet — which hub holds what, and whose papers or service are due.',
            'from'   => 'FROM vehicles vh
                         LEFT JOIN hubs h ON h.id = vh.hub_id AND h.tenant_id = vh.tenant_id',
            'tenant_col'  => 'vh.tenant_id',
            'date_fields' => [
                'created_at'       => ['label' => 'Added on',          'sql' => 'vh.created_at'],
                'purchased_on'     => ['label' => 'Purchased on',      'sql' => 'vh.purchased_on'],
                'insurance_expiry' => ['label' => 'Insurance expires', 'sql' => 'vh.insurance_expiry'],
                'fitness_expiry'   => ['label' => 'Fitness expires',   'sql' => 'vh.fitness_expiry'],
                'next_maintenance' => ['label' => 'Service due',       'sql' => 'vh.next_maintenance_date'],
            ],
            'default_date'    => 'created_at',
            'default_columns' => ['registration', 'make', 'model', 'vehicle_type', 'hub_name', 'status', 'papers_state'],
            'fields' => [
                'vehicle_code'       => ['label' => 'Code',         'sql' => 'vh.vehicle_code',          'type' => 'text'],
                'registration'       => ['label' => 'Registration', 'sql' => 'vh.registration',          'type' => 'text'],
                'make'               => ['label' => 'Make',         'sql' => 'vh.make',                  'type' => 'text'],
                'model'              => ['label' => 'Model',        'sql' => 'vh.model',                 'type' => 'text'],
                'vehicle_type'       => ['label' => 'Type',         'sql' => 'vh.vehicle_type',          'type' => 'enum', 'options' => Mptv::VEHICLE_TYPES],
                'hub_name'           => ['label' => 'Hub',          'sql' => 'h.name',                   'type' => 'text'],
                'district'           => ['label' => 'District',     'sql' => 'h.district',               'type' => 'text'],
                'status'             => ['label' => 'Status',       'sql' => 'vh.status',                'type' => 'enum', 'options' => Mptv::VEHICLE_STATUSES],
                'insurance_provider' => ['label' => 'Insurer',      'sql' => 'vh.insurance_provider',    'type' => 'text'],
                'insurance_expiry'   => ['label' => 'Insurance to', 'sql' => 'vh.insurance_expiry',      'type' => 'date', 'group' => false],
                'fitness_expiry'     => ['label' => 'Fitness to',   'sql' => 'vh.fitness_expiry',        'type' => 'date', 'group' => false],
                'next_maintenance'   => ['label' => 'Service due',  'sql' => 'vh.next_maintenance_date', 'type' => 'date', 'group' => false],
                'unit_price'         => ['label' => 'Cost',         'sql' => 'vh.unit_price',            'type' => 'money', 'group' => false],
                // One column answering "is this legal to drive today", which is
                // otherwise two date comparisons done by eye on every row. Sorted
                // by the leading digit so the worst state heads the list.
                'papers_state' => ['label' => 'Papers', 'sql' => "CASE
                        WHEN vh.insurance_expiry IS NULL AND vh.fitness_expiry IS NULL THEN '3 Not on file'
                        WHEN (vh.insurance_expiry IS NOT NULL AND vh.insurance_expiry < CURDATE())
                          OR (vh.fitness_expiry   IS NOT NULL AND vh.fitness_expiry   < CURDATE()) THEN '0 Expired'
                        WHEN (vh.insurance_expiry IS NOT NULL AND vh.insurance_expiry < DATE_ADD(CURDATE(), INTERVAL 30 DAY))
                          OR (vh.fitness_expiry   IS NOT NULL AND vh.fitness_expiry   < DATE_ADD(CURDATE(), INTERVAL 30 DAY)) THEN '1 Expiring soon'
                        ELSE '2 Valid' END", 'type' => 'text'],
                'created_at' => ['label' => 'Added', 'sql' => 'vh.created_at', 'type' => 'datetime', 'group' => false],
            ],
            'measures' => [
                'count'            => ['label' => 'Vehicles',         'sql' => 'COUNT(*)',                                              'type' => 'number'],
                'active'           => ['label' => 'Active',           'sql' => "SUM(CASE WHEN vh.status = 'active' THEN 1 ELSE 0 END)", 'type' => 'number'],
                'insurance_lapsed' => ['label' => 'Insurance lapsed', 'sql' => 'SUM(CASE WHEN vh.insurance_expiry IS NOT NULL AND vh.insurance_expiry < CURDATE() THEN 1 ELSE 0 END)',       'type' => 'number'],
                'fitness_lapsed'   => ['label' => 'Fitness lapsed',   'sql' => 'SUM(CASE WHEN vh.fitness_expiry   IS NOT NULL AND vh.fitness_expiry   < CURDATE() THEN 1 ELSE 0 END)',       'type' => 'number'],
                'service_due'      => ['label' => 'Service due',      'sql' => 'SUM(CASE WHEN vh.next_maintenance_date IS NOT NULL AND vh.next_maintenance_date <= CURDATE() THEN 1 ELSE 0 END)', 'type' => 'number'],
                'fleet_cost'       => ['label' => 'Fleet cost',       'sql' => 'ROUND(SUM(vh.unit_price), 2)',                          'type' => 'money'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // OPERATOR LEDGER — what each operator owes and what has come in.
        //
        // The SIGN of `amount` is the direction and is obeyed here rather than
        // re-derived from `kind` (Mptv::LEDGER_KINDS says so, and
        // AdminOperatorDuesController sums the column raw for exactly this
        // reason): positive means the operator owes more, negative means less.
        // So `balance` is a plain SUM, and charged/settled split on the sign.
        // Keying off `kind` instead would report a paid-up operator as the
        // biggest debtor on the list.
        // ─────────────────────────────────────────────────────────────────────
        $ds['operator_ledger'] = [
            'label'  => 'Operator dues',
            'module' => 'sales',
            'blurb'  => 'The operator ledger — what was charged, what was settled, and what is still outstanding.',
            'from'   => 'FROM mptv_operator_ledger ol
                         LEFT JOIN operators o ON o.id = ol.operator_id AND o.tenant_id = ol.tenant_id
                         LEFT JOIN hubs      h ON h.id = o.hub_id       AND h.tenant_id = ol.tenant_id',
            'tenant_col'  => 'ol.tenant_id',
            'date_fields' => [
                'entry_date' => ['label' => 'Entry date',  'sql' => 'ol.entry_date'],
                'created_at' => ['label' => 'Recorded on', 'sql' => 'ol.created_at'],
            ],
            'default_date'    => 'entry_date',
            'default_columns' => ['entry_date', 'operator_name', 'operator_code', 'kind', 'direction', 'amount'],
            'fields' => [
                'entry_date'    => ['label' => 'Entry date',    'sql' => 'ol.entry_date',   'type' => 'date', 'group' => false],
                'operator_name' => ['label' => 'Operator',      'sql' => 'o.name',          'type' => 'text'],
                'operator_code' => ['label' => 'Operator code', 'sql' => 'o.operator_code', 'type' => 'text'],
                'operator_area' => ['label' => 'Area',          'sql' => 'o.area',          'type' => 'text'],
                'taluk'         => ['label' => 'Taluk',         'sql' => 'o.taluk',         'type' => 'text'],
                'hub_name'      => ['label' => 'Hub',           'sql' => 'h.name',          'type' => 'text'],
                'kind'          => ['label' => 'Entry type',    'sql' => 'ol.kind',         'type' => 'enum', 'options' => Mptv::LEDGER_KINDS],
                'reference'     => ['label' => 'Reference',     'sql' => 'ol.reference',    'type' => 'text', 'group' => false],
                'amount'        => ['label' => 'Amount',        'sql' => 'ol.amount',       'type' => 'money', 'group' => false],
                'direction'     => ['label' => 'Direction',     'sql' => "CASE WHEN ol.amount < 0 THEN 'Paid' ELSE 'Charged' END", 'type' => 'text'],
                'notes'         => ['label' => 'Notes',         'sql' => 'ol.notes',        'type' => 'text', 'group' => false],
                'month'         => ['label' => 'Month',         'sql' => "DATE_FORMAT(ol.entry_date, '%Y-%m')", 'type' => 'text'],
            ],
            'measures' => [
                'count'     => ['label' => 'Entries',     'sql' => 'COUNT(*)',                                                                     'type' => 'number'],
                'charged'   => ['label' => 'Charged',     'sql' => 'ROUND(SUM(CASE WHEN ol.amount > 0 THEN ol.amount ELSE 0 END), 2)',       'type' => 'money'],
                'settled'   => ['label' => 'Settled',     'sql' => 'ROUND(-SUM(CASE WHEN ol.amount < 0 THEN ol.amount ELSE 0 END), 2)',      'type' => 'money'],
                'balance'   => ['label' => 'Outstanding', 'sql' => 'ROUND(SUM(ol.amount), 2)',                                               'type' => 'money'],
                'operators' => ['label' => 'Operators',   'sql' => 'COUNT(DISTINCT ol.operator_id)',                                               'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // BOX ADJUSTMENTS — the swap register. A faulty box either came back as
        // a swap or was settled in cash, and which of the two decides whether
        // anything reached the operator's ledger at all.
        // ─────────────────────────────────────────────────────────────────────
        $ds['box_replacements'] = [
            'label'  => 'Box adjustments',
            'module' => 'sales',
            'blurb'  => 'Box swaps and cash in lieu — what came back, what went out, and what was paid instead.',
            'from'   => 'FROM mptv_box_replacements br
                         LEFT JOIN operators o  ON o.id  = br.operator_id AND o.tenant_id  = br.tenant_id
                         LEFT JOIN hubs      h  ON h.id  = o.hub_id       AND h.tenant_id  = br.tenant_id
                         LEFT JOIN machines  om ON om.id = br.old_unit_id AND om.tenant_id = br.tenant_id
                         LEFT JOIN machines  nm ON nm.id = br.new_unit_id AND nm.tenant_id = br.tenant_id',
            'tenant_col'  => 'br.tenant_id',
            'date_fields' => [
                'replaced_on' => ['label' => 'Replaced on', 'sql' => 'br.replaced_on'],
                'created_at'  => ['label' => 'Recorded on', 'sql' => 'br.created_at'],
            ],
            'default_date'    => 'replaced_on',
            'default_columns' => ['replaced_on', 'operator_name', 'old_serial', 'new_machine', 'mode', 'cash_amount'],
            'fields' => [
                'replaced_on'   => ['label' => 'Replaced on',   'sql' => 'br.replaced_on',  'type' => 'date', 'group' => false],
                'operator_name' => ['label' => 'Operator',      'sql' => 'o.name',          'type' => 'text'],
                'operator_code' => ['label' => 'Operator code', 'sql' => 'o.operator_code', 'type' => 'text'],
                'operator_area' => ['label' => 'Area',          'sql' => 'o.area',          'type' => 'text'],
                'hub_name'      => ['label' => 'Hub',           'sql' => 'h.name',          'type' => 'text'],
                'mode'          => ['label' => 'Settled as',    'sql' => 'br.mode',         'type' => 'enum', 'options' => Mptv::REPLACEMENT_MODES],
                'old_serial'    => ['label' => 'Old serial',    'sql' => 'br.old_serial',   'type' => 'text', 'group' => false],
                'old_machine'   => ['label' => 'Old unit',      'sql' => 'om.machine_id',   'type' => 'text', 'group' => false],
                'new_machine'   => ['label' => 'New unit',      'sql' => 'nm.machine_id',   'type' => 'text', 'group' => false],
                'cash_amount'   => ['label' => 'Cash paid',     'sql' => 'br.cash_amount',  'type' => 'money', 'group' => false],
                'notes'         => ['label' => 'Notes',         'sql' => 'br.notes',        'type' => 'text', 'group' => false],
                'month'         => ['label' => 'Month',         'sql' => "DATE_FORMAT(br.replaced_on, '%Y-%m')", 'type' => 'text'],
            ],
            'measures' => [
                'count'     => ['label' => 'Adjustments',  'sql' => 'COUNT(*)',                                          'type' => 'number'],
                'swaps'     => ['label' => 'Swaps',        'sql' => "SUM(CASE WHEN br.mode = 'swap' THEN 1 ELSE 0 END)", 'type' => 'number'],
                'cash'      => ['label' => 'Cash in lieu', 'sql' => "SUM(CASE WHEN br.mode = 'cash' THEN 1 ELSE 0 END)", 'type' => 'number'],
                'cash_paid' => ['label' => 'Cash paid',    'sql' => 'ROUND(SUM(br.cash_amount), 2)',                     'type' => 'money'],
                'operators' => ['label' => 'Operators',    'sql' => 'COUNT(DISTINCT br.operator_id)',                    'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // LEAVE REGISTER — days off, beside the register of days worked.
        //
        // `hr_leave_requests.employee_key` is a varchar holding the same number
        // as `employees.id` (AdminLeaveController says so where it joins
        // attendance the same way), hence the join on e.id below rather than on
        // a column of that name — there isn't one.
        //
        // Governed by `hr_attendance`: whoever may read the company's days
        // worked is who may read its days off.
        // ─────────────────────────────────────────────────────────────────────
        $ds['leave_requests'] = [
            'label'  => 'Leave register',
            'module' => 'hr_attendance',
            'blurb'  => 'Leave applied for and granted — by type, by person, and what is still awaiting a decision.',
            'from'   => 'FROM hr_leave_requests lr
                         LEFT JOIN hr_leave_types lt ON lt.leave_type_id = lr.leave_type_id AND lt.tenant_id = lr.tenant_id
                         LEFT JOIN employees      e  ON e.id = lr.employee_key              AND e.tenant_id  = lr.tenant_id
                         LEFT JOIN hubs           h  ON h.id = e.hub_id                     AND h.tenant_id  = lr.tenant_id',
            'tenant_col'  => 'lr.tenant_id',
            'date_fields' => [
                'start_date'   => ['label' => 'Leave starts', 'sql' => 'lr.start_date'],
                'end_date'     => ['label' => 'Leave ends',   'sql' => 'lr.end_date'],
                'submitted_at' => ['label' => 'Applied on',   'sql' => 'lr.submitted_at'],
            ],
            'default_date'    => 'start_date',
            'default_columns' => ['employee_name', 'leave_type', 'start_date', 'end_date', 'requested_days', 'status'],
            'fields' => [
                'employee_name'  => ['label' => 'Employee',    'sql' => 'e.name',            'type' => 'text'],
                'staff_role'     => ['label' => 'Role',        'sql' => 'e.staff_role',      'type' => 'enum', 'options' => StaffRole::allKeys()],
                'designation'    => ['label' => 'Designation', 'sql' => 'e.designation',     'type' => 'text'],
                'department'     => ['label' => 'Department',  'sql' => 'e.department',      'type' => 'text'],
                'hub_name'       => ['label' => 'Hub',         'sql' => 'h.name',            'type' => 'text'],
                'leave_type'     => ['label' => 'Leave type',  'sql' => 'lt.name',           'type' => 'text'],
                'is_paid'        => ['label' => 'Paid leave',  'sql' => 'lt.is_paid',        'type' => 'bool'],
                'start_date'     => ['label' => 'From',        'sql' => 'lr.start_date',     'type' => 'date', 'group' => false],
                'end_date'       => ['label' => 'To',          'sql' => 'lr.end_date',       'type' => 'date', 'group' => false],
                'requested_days' => ['label' => 'Days',        'sql' => 'lr.requested_days', 'type' => 'number', 'group' => false],
                'balance_year'   => ['label' => 'Year',        'sql' => 'lr.balance_year',   'type' => 'text'],
                'status'         => ['label' => 'Status',      'sql' => 'lr.status',         'type' => 'enum', 'options' => ['submitted', 'approved', 'rejected']],
                'reason'         => ['label' => 'Reason',      'sql' => 'lr.reason',         'type' => 'text', 'group' => false],
                'month'          => ['label' => 'Month',       'sql' => "DATE_FORMAT(lr.start_date, '%Y-%m')", 'type' => 'text'],
            ],
            'measures' => [
                'count'         => ['label' => 'Requests',     'sql' => 'COUNT(*)',                                                  'type' => 'number'],
                'approved'      => ['label' => 'Approved',     'sql' => "SUM(CASE WHEN lr.status = 'approved'  THEN 1 ELSE 0 END)",  'type' => 'number'],
                'pending'       => ['label' => 'Awaiting',     'sql' => "SUM(CASE WHEN lr.status = 'submitted' THEN 1 ELSE 0 END)",  'type' => 'number'],
                'rejected'      => ['label' => 'Rejected',     'sql' => "SUM(CASE WHEN lr.status = 'rejected'  THEN 1 ELSE 0 END)",  'type' => 'number'],
                'days_approved' => ['label' => 'Days granted', 'sql' => "ROUND(SUM(CASE WHEN lr.status = 'approved' THEN lr.requested_days ELSE 0 END), 2)", 'type' => 'number'],
                'employees'     => ['label' => 'Employees',    'sql' => 'COUNT(DISTINCT lr.employee_key)',                           'type' => 'number'],
            ],
        ];

        // ─────────────────────────────────────────────────────────────────────
        // Stock and spares — the same register, the other side of it.
        //
        // `machines` holds assets, stock and spares in one table, so scoping the
        // Assets report (above) to class 'asset' would have made the other two
        // unreportable. This is that dataset's twin, differing only in the rows
        // it admits: same columns, same joins, same filters, so a question you
        // can ask of an asset you can ask of a set-top box.
        //
        // Derived rather than retyped — a column added to the Assets report
        // appears here too, and the two cannot drift apart.
        // ─────────────────────────────────────────────────────────────────────
        if (isset($ds['machines'])) {
            $stock = $ds['machines'];
            $stock['label']      = 'Stock and spares';
            $stock['blurb']      = 'Sellable stock and spare parts — what is on the shelf, what has gone out.';
            $stock['base_where'] = "m.inventory_class IN ('stock', 'spare')";
            $ds['machines_stock'] = $stock;
        }

        return $cache = $ds;
    }

    /** One dataset, or null when the key is not one we publish. */
    public static function dataset(string $key): ?array
    {
        return self::datasets()[$key] ?? null;
    }

    /**
     * The catalogue as the builder UI needs it — labels, types, options.
     *
     * Deliberately strips every `sql` value. The browser has no use for the
     * expression and publishing it would tell an attacker the exact shape of
     * the query they cannot influence anyway; there is no reason to help.
     */
    public static function publicCatalogue(): array
    {
        $out = [];
        foreach (self::datasets() as $key => $ds) {
            $fields = [];
            foreach ($ds['fields'] as $fk => $f) {
                $fields[] = [
                    'key'        => $fk,
                    'label'      => $f['label'],
                    'type'       => $f['type'],
                    'options'    => $f['options'] ?? null,
                    'groupable'  => ($f['group']  ?? true) !== false,
                    'filterable' => ($f['filter'] ?? true) !== false,
                ];
            }
            $measures = [];
            foreach ($ds['measures'] as $mk => $m) {
                $measures[] = ['key' => $mk, 'label' => $m['label'], 'type' => $m['type']];
            }
            $dates = [];
            foreach ($ds['date_fields'] as $dk => $d) {
                $dates[] = ['key' => $dk, 'label' => $d['label']];
            }
            $out[] = [
                'key'             => $key,
                'label'           => $ds['label'],
                'blurb'           => $ds['blurb'],
                'module'          => $ds['module'],
                'fields'          => $fields,
                'measures'        => $measures,
                'date_fields'     => $dates,
                'default_date'    => $ds['default_date'],
                'default_columns' => $ds['default_columns'],
            ];
        }
        return $out;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // CURATED PRESETS
    //
    // Each is a definition the engine runs exactly as it runs a hand-built one.
    // That is the point: a preset is not a second code path with its own SQL, it
    // is a saved answer to a question somebody asks every week. "Open in builder"
    // therefore always works, and a preset can never do something the builder
    // cannot — which is what stops the two from drifting apart.
    //
    // `why` is shown in the UI. A report nobody can explain is a report nobody
    // acts on, and MP TV's complaint was precisely that the existing four were
    // "too generalized".
    // ─────────────────────────────────────────────────────────────────────────

    public const CATEGORIES = [
        'service'   => 'Service & SLA',
        'field'     => 'Field workforce',
        'billing'   => 'Billing & collection',
        'base'      => 'Subscriber base',
        'network'   => 'Network & coverage',
        'inventory' => 'Inventory & assets',
    ];

    /** @return array<string,array<string,mixed>> */
    public static function presets(): array
    {
        static $cache = null;
        if ($cache !== null) {
            return $cache;
        }

        $p = [];

        // ── Service & SLA ────────────────────────────────────────────────────
        $p['sla-breaches'] = [
            'name'     => 'SLA breaches — open now',
            'category' => 'service',
            'why'      => 'Every open ticket that has crossed an escalation timer or was never even viewed. This is the standup list: a fault MP TV has not looked at is the one that becomes a cancellation.',
            'definition' => [
                'dataset' => 'tickets',
                'columns' => ['ticket_number', 'customer_name', 'customer_area', 'hub_name', 'technician', 'priority', 'sla_state', 'age_hours', 'escalation_level'],
                'filters' => [
                    ['field' => 'status', 'op' => 'not_in', 'value' => ['resolved', 'closed']],
                ],
                'sort' => 'age_hours', 'dir' => 'desc',
                // all_time on purpose: the filter already restricts this to open
                // work, and a 90-day window would hide the very tickets that
                // have been open longest — the ones this report exists for.
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['ticket-ageing'] = [
            'name'     => 'Ticket Ageing',
            'category' => 'service',
            'why'      => 'How long the open queue has been waiting, in bands. Average time-to-fix is a lagging number; this is the leading one — it shows the backlog forming before it shows up in the average.',
            'definition' => [
                'dataset'  => 'tickets',
                'group_by' => ['age_bucket', 'hub_name'],
                'measures' => ['count', 'unassigned', 'escalated', 'avg_resolution_hours'],
                'filters'  => [['field' => 'status', 'op' => 'not_in', 'value' => ['resolved', 'closed']]],
                'sort' => 'age_bucket', 'dir' => 'asc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['mttr-by-hub'] = [
            'name'     => 'Hub Repair Time',
            'category' => 'service',
            'why'      => 'Mean time to repair is the cost driver every MSO manages. Split by hub it stops being a company average and starts pointing at a cause — a hub with a bad MTTR usually has a plant problem or nobody on it.',
            'definition' => [
                'dataset'  => 'tickets',
                'group_by' => ['hub_name'],
                'measures' => ['count', 'resolved', 'avg_resolution_hours', 'max_resolution_hours', 'truck_roll_pct', 'escalation_rate'],
                'sort' => 'avg_resolution_hours', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'this_month',
            ],
        ];
        $p['truck-roll-ratio'] = [
            'name'     => 'Monthly Truck Rolls',
            'category' => 'service',
            'why'      => 'A site visit is the single most expensive thing MP TV does; a remote fix costs almost nothing. The ratio between them, tracked over months, is the biggest available lever on cost-to-serve.',
            'definition' => [
                'dataset'  => 'tickets',
                'group_by' => ['month'],
                'measures' => ['count', 'in_person', 'remote', 'truck_roll_pct', 'avg_resolution_hours'],
                'sort' => 'month', 'dir' => 'asc',
                'date_field' => 'created_at', 'range' => 'last_365_days',
            ],
        ];
        $p['repeat-faults'] = [
            'name'     => 'Repeat Customer Faults',
            'category' => 'service',
            'why'      => 'Customers who raised more than one fault in the window. A repeat is a first-time fix that failed — a second truck roll that should not have happened — and repeat faults are the strongest churn predictor a broadband operator has.',
            'definition' => [
                'dataset'  => 'tickets',
                'group_by' => ['customer_name', 'customer_area', 'hub_name'],
                'measures' => ['count', 'in_person', 'repeats', 'avg_resolution_hours'],
                'sort' => 'count', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'last_90_days',
            ],
        ];
        $p['defect-pareto'] = [
            'name'     => 'Fault Breakdown',
            'category' => 'service',
            'why'      => 'Faults grouped by defect and by which line they were on. The 80/20 here tells the store what to stock and the trainer what to teach; without it both are guessing.',
            'definition' => [
                'dataset'  => 'tickets',
                'group_by' => ['defect_category', 'line_category'],
                'measures' => ['count', 'in_person', 'avg_resolution_hours', 'repeat_rate'],
                'sort' => 'count', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'last_90_days',
            ],
        ];
        $p['escalation-log'] = [
            'name'     => 'Hub Escalations',
            'category' => 'service',
            'why'      => 'Where the escalation timers keep firing. A hub that escalates constantly is either understaffed or has work being logged that nobody owns.',
            'definition' => [
                'dataset'  => 'tickets',
                'group_by' => ['hub_name', 'escalation_level'],
                'measures' => ['count', 'still_open', 'avg_response_minutes', 'avg_resolution_hours'],
                'filters'  => [['field' => 'escalation_level', 'op' => 'gt', 'value' => 0]],
                'sort' => 'count', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'last_90_days',
            ],
        ];
        $p['unassigned-queue'] = [
            'name'     => 'Unassigned Tickets',
            'category' => 'service',
            'why'      => 'Open work with no technician on it, or named to one who has not accepted. Both are jobs where the clock is running and nobody is actually holding the ticket.',
            'definition' => [
                'dataset' => 'tickets',
                'columns' => ['ticket_number', 'created_at', 'customer_name', 'hub_name', 'priority', 'assignment_state', 'age_hours'],
                'filters' => [
                    ['field' => 'status',           'op' => 'not_in', 'value' => ['resolved', 'closed']],
                    ['field' => 'assignment_state', 'op' => 'ne',     'value' => 'Accepted'],
                ],
                'sort' => 'age_hours', 'dir' => 'desc',
                // Open work is never windowed away — see sla-breaches.
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['call-volume-by-hour'] = [
            'name'     => 'Hourly Fault Volume',
            'category' => 'service',
            'why'      => 'When the calls actually come in. The Help Desk shift is currently set by habit; this is the evidence for setting it by demand.',
            'definition' => [
                'dataset'  => 'tickets',
                'group_by' => ['raised_hour'],
                'measures' => ['count', 'in_person', 'avg_response_minutes'],
                'sort' => 'raised_hour', 'dir' => 'asc',
                'date_field' => 'created_at', 'range' => 'last_90_days',
            ],
        ];

        // ── Field workforce ──────────────────────────────────────────────────
        $p['technician-productivity'] = [
            'name'     => 'Technician Productivity',
            'category' => 'field',
            'why'      => 'Jobs closed per technician with turnaround alongside. Volume without turnaround rewards whoever closes fastest regardless of quality; the repeat column is what keeps that honest.',
            'definition' => [
                'dataset'  => 'tickets',
                'group_by' => ['technician', 'technician_role'],
                'measures' => ['count', 'resolved', 'resolution_rate', 'avg_resolution_hours', 'in_person', 'repeats'],
                'filters'  => [['field' => 'technician', 'op' => 'not_null', 'value' => null]],
                'sort' => 'resolved', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'this_month',
            ],
        ];
        $p['technician-response'] = [
            'name'     => 'Response Acceptance Times',
'lede'     => 'How long a job waits to be accepted, and a fault to be looked at.',
            'category' => 'field',
            'why'      => 'How long between a job being assigned and the technician accepting it, and between raising and first view. These are the two things the escalation timers measure — this is who they would fire on.',
            'definition' => [
                'dataset'  => 'tickets',
                'group_by' => ['technician'],
                'measures' => ['count', 'avg_response_minutes', 'avg_accept_minutes', 'escalated', 'escalation_rate'],
                'filters'  => [['field' => 'technician', 'op' => 'not_null', 'value' => null]],
                'sort' => 'avg_accept_minutes', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'this_month',
            ],
        ];
        $p['visit-proof-compliance'] = [
            'name'     => 'Visit Proof Compliance',
            'category' => 'field',
            'why'      => 'An in-person fix is not done without GPS-off and a photo. Sessions with no photo, or never closed at all, are visits nobody can stand behind if the customer disputes them.',
            'definition' => [
                'dataset'  => 'job_visits',
                'group_by' => ['employee_name'],
                'measures' => ['count', 'days', 'hours', 'no_proof', 'proof_rate', 'open_sessions', 'visits_per_day'],
                'sort' => 'no_proof', 'dir' => 'desc',
                'date_field' => 'date', 'range' => 'this_month',
            ],
        ];
        $p['open-visit-sessions'] = [
            'name'     => 'Open Visit Sessions',
            'category' => 'field',
            'why'      => 'A GPS session that was switched on and never off. Every one is an unbounded shift on the record and an unproven visit.',
            'definition' => [
                'dataset' => 'job_visits',
                'columns' => ['date', 'employee_name', 'ticket_number', 'customer_name', 'check_in_time', 'location_name', 'proof_state'],
                'filters' => [['field' => 'session_state', 'op' => 'eq', 'value' => 'Still open']],
                'sort' => 'date', 'dir' => 'desc',
                // A session left open six months ago is the worst case, not one
                // to window out of the report.
                'date_field' => 'date', 'range' => 'all_time',
            ],
        ];
        $p['attendance-geofence'] = [
            'name'     => 'Boundary Clock-ins',
            'category' => 'field',
            'why'      => 'Office boundaries define where staff may clock in from. A check-in recorded outside it is either a boundary set wrong or a day marked from somewhere else — both worth knowing before payroll runs.',
            'definition' => [
                'dataset'  => 'hr_attendance',
                'group_by' => ['employee_name', 'geofence_state'],
                'measures' => ['count', 'present', 'late_days', 'late_minutes', 'outside_boundary'],
                'sort' => 'outside_boundary', 'dir' => 'desc',
                'date_field' => 'date', 'range' => 'this_month',
            ],
        ];
        $p['attendance-summary'] = [
            'name'     => 'Attendance Summary',
            'category' => 'field',
            'why'      => 'Presence, hours and lateness per person for the month — the sheet payroll is actually run from.',
            'definition' => [
                'dataset'  => 'hr_attendance',
                'group_by' => ['employee_name', 'staff_role'],
                'measures' => ['present', 'absent', 'half_day', 'leave', 'attendance_rate', 'hours', 'late_days'],
                'sort' => 'attendance_rate', 'dir' => 'asc',
                'date_field' => 'date', 'range' => 'this_month',
            ],
        ];

        // ── Billing & collection ─────────────────────────────────────────────
        $p['collection-summary'] = [
            'name'     => 'Monthly Collections',
            'category' => 'billing',
            'why'      => 'Billed against collected, month by month, with the collection percentage. The one number the owner asks for first.',
            'definition' => [
                'dataset'  => 'recharges',
                'group_by' => ['period_month'],
                'measures' => ['count', 'paid_count', 'pending_count', 'billed', 'collected', 'outstanding', 'collection_rate'],
                'sort' => 'period_month', 'dir' => 'desc',
                'date_field' => 'period_start', 'range' => 'last_365_days',
            ],
        ];
        $p['recharge-ageing'] = [
            'name'     => 'Recharge Ageing',
            'category' => 'billing',
            'why'      => 'Unpaid recharges bucketed by how far past due they are. Migration 130 added period_due and nothing has ever reported on it — until now "overdue" meant "not paid this calendar month", which is not the same question for a customer on a rolling-30 cycle.',
            'definition' => [
                'dataset'  => 'recharges',
                'group_by' => ['ageing_bucket'],
                'measures' => ['count', 'outstanding', 'avg_amount', 'payers'],
                'filters'  => [['field' => 'status', 'op' => 'ne', 'value' => 'paid']],
                'sort' => 'ageing_bucket', 'dir' => 'asc',
                // all_time: a cycle unpaid for two years belongs in the 60+ band,
                // not outside the report.
                'date_field' => 'period_start', 'range' => 'all_time',
            ],
        ];
        $p['overdue-call-list'] = [
            'name'     => 'Overdue — call list',
            'category' => 'billing',
            'why'      => 'Every unpaid recharge with the phone number next to it, worst first. A collection report that cannot be dialled from is a report that gets printed and put down.',
            'definition' => [
                'dataset' => 'recharges',
                'columns' => ['customer_name', 'customer_phone', 'customer_area', 'hub_name', 'period_month', 'amount', 'period_due', 'days_overdue', 'ageing_bucket'],
                'filters' => [['field' => 'status', 'op' => 'ne', 'value' => 'paid']],
                'sort' => 'days_overdue', 'dir' => 'desc',
                // Nothing unpaid is ever out of scope for a collection list.
                'date_field' => 'period_start', 'range' => 'all_time',
            ],
        ];
        $p['collection-by-area'] = [
            'name'     => 'Area Collections',
            'category' => 'billing',
            'why'      => 'Where the money is not coming in. Collection is rarely uniform across a footprint, and the area with the worst rate is usually the one whose service is worst too — cross-read this with faults per hub.',
            'definition' => [
                'dataset'  => 'recharges',
                'group_by' => ['customer_area', 'hub_name'],
                'measures' => ['count', 'billed', 'collected', 'outstanding', 'collection_rate'],
                'sort' => 'outstanding', 'dir' => 'desc',
                'date_field' => 'period_start', 'range' => 'this_month',
            ],
        ];
        $p['payment-methods'] = [
            'name'     => 'Payment Methods',
            'category' => 'billing',
            'why'      => 'Cash against UPI against bank, with the average days-to-pay for each. Cash collection has a carrying cost and a leakage risk that the other methods do not; this is the number that justifies pushing UPI.',
            'definition' => [
                'dataset'  => 'recharges',
                'group_by' => ['method'],
                'measures' => ['paid_count', 'collected', 'avg_amount', 'avg_days_to_pay'],
                'filters'  => [['field' => 'status', 'op' => 'eq', 'value' => 'paid']],
                'sort' => 'collected', 'dir' => 'desc',
                'date_field' => 'paid_on', 'range' => 'last_90_days',
            ],
        ];
        $p['asset-spend'] = [
            'name'     => 'Vendor Spend',
            'category' => 'billing',
            'why'      => 'What went out, to whom, with tax separated. The only outgoing money the system records, so it is the only cost side any margin conversation can start from.',
            'definition' => [
                'dataset'  => 'asset_purchases',
                'group_by' => ['vendor'],
                'measures' => ['count', 'taxable', 'tax', 'total', 'avg_bill'],
                'sort' => 'total', 'dir' => 'desc',
                'date_field' => 'purchase_date', 'range' => 'this_year',
            ],
        ];

        // ── Subscriber base ──────────────────────────────────────────────────
        $p['arpu-by-area'] = [
            'name'     => 'Area ARPU',
            'category' => 'base',
            'why'      => 'Average revenue per user, split by area and hub. ARPU is how every ISP measures the quality of its base rather than its size — two areas with the same customer count can be worth very different amounts.',
            'definition' => [
                'dataset'  => 'customers',
                'group_by' => ['area', 'hub_name'],
                'measures' => ['count', 'active', 'arpu', 'monthly_billing', 'avg_tenure_months'],
                'filters'  => [['field' => 'status', 'op' => 'eq', 'value' => 'active']],
                'sort' => 'monthly_billing', 'dir' => 'desc',
                'date_field' => 'connection_date', 'range' => 'all_time',
            ],
        ];
        $p['net-adds'] = [
            'name'     => 'Monthly Connections',
            'category' => 'base',
            'why'      => 'Gross additions per month from the connection date, with what they are worth. Growth is the top line of the business and nothing in the app currently shows it as a trend.',
            'definition' => [
                'dataset'  => 'customers',
                'group_by' => ['connection_month'],
                'measures' => ['count', 'active', 'inactive', 'arpu', 'monthly_billing'],
                'sort' => 'connection_month', 'dir' => 'desc',
                'date_field' => 'connection_date', 'range' => 'last_365_days',
            ],
        ];
        $p['churn-inactive'] = [
            'name'     => 'Customer Disconnections',
            'category' => 'base',
            'why'      => 'Customers no longer active, with how long they had been connected. HONEST CAVEAT: there is no disconnection date on the record, so this is read from status and cannot be dated — it answers "who has gone" and not "when". Tenure at least says whether they left early.',
            'definition' => [
                'dataset'  => 'customers',
                'group_by' => ['tenure_band', 'hub_name'],
                'measures' => ['count', 'arpu'],
                'filters'  => [['field' => 'status', 'op' => 'ne', 'value' => 'active']],
                'sort' => 'count', 'dir' => 'desc',
                'date_field' => 'connection_date', 'range' => 'all_time',
            ],
        ];
        $p['base-mix'] = [
            'name'     => 'Subscriber Base Mix',
'lede'     => 'What the subscriber base is made of, and what each part is worth.',
            'category' => 'base',
            'why'      => 'The shape of the subscriber base: which line types and product types it is made of, and what each is worth. This is the cut a package or price change is modelled against.',
            'definition' => [
                'dataset'  => 'customers',
                'group_by' => ['line_type', 'customer_type', 'billing_cycle'],
                'measures' => ['count', 'active', 'arpu', 'monthly_billing', 'cctv'],
                'sort' => 'count', 'dir' => 'desc',
                'date_field' => 'connection_date', 'range' => 'all_time',
            ],
        ];
        $p['long-tenure-at-risk'] = [
            'name'     => 'Loyal Customer Dues',
            'category' => 'base',
            'why'      => 'Customers of three years or more whose payment date has passed. These are the most expensive people to lose and the easiest to save, and they are invisible in a report that only sorts on amount.',
            'definition' => [
                'dataset' => 'customers',
                'columns' => ['customer_code', 'name', 'phone', 'area', 'hub_name', 'tenure_months', 'recharge_amount', 'period_due', 'days_overdue'],
                'filters' => [
                    ['field' => 'status',        'op' => 'eq', 'value' => 'active'],
                    ['field' => 'tenure_months', 'op' => 'gte', 'value' => 36],
                    ['field' => 'days_overdue',  'op' => 'gt',  'value' => 0],
                ],
                'sort' => 'days_overdue', 'dir' => 'desc',
                'date_field' => 'connection_date', 'range' => 'all_time',
            ],
        ];

        // ── Network & coverage ───────────────────────────────────────────────
        $p['hub-load'] = [
            'name'     => 'Hub Workload',
            'category' => 'network',
            'why'      => 'What each hub carries against who is on it, plus faults per hundred customers. The fault rate is the fair comparison — a big hub with more tickets is not necessarily a worse one.',
            'definition' => [
                'dataset' => 'hubs',
                'columns' => ['hub_code', 'name', 'area', 'customers', 'operators', 'lines_served', 'technicians', 'open_tickets', 'tickets_30d', 'fault_rate_per_100', 'staffing'],
                'sort' => 'fault_rate_per_100', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['coverage-gaps'] = [
            'name'     => 'Unstaffed Hubs',
            'category' => 'network',
            'why'      => 'Coverage gaps in one list. Every row is work that physically cannot be done by anyone mapped to that hub, which is the most urgent coverage failure the network can have.',
            'definition' => [
                'dataset' => 'hubs',
                'columns' => ['hub_code', 'name', 'area', 'district', 'customers', 'open_tickets', 'technicians', 'staffing'],
                'filters' => [['field' => 'staffing', 'op' => 'eq', 'value' => 'Unstaffed with open work']],
                'sort' => 'open_tickets', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['patrol-findings'] = [
            'name'     => 'Patrol Action Findings',
            'category' => 'network',
            'why'      => 'Hubs a patrol marked attention or critical. Patrols exist to catch plant problems before they become faults, and that only works if what the patrol found is read afterwards.',
            'definition' => [
                'dataset' => 'patrol_visits',
                'columns' => ['patrol_date', 'hub_name', 'hub_area', 'hub_condition', 'findings', 'led_by'],
                'filters' => [['field' => 'hub_condition', 'op' => 'in', 'value' => ['attention', 'critical']]],
                'sort' => 'patrol_date', 'dir' => 'desc',
                'date_field' => 'patrol_date', 'range' => 'last_90_days',
            ],
        ];
        $p['patrol-coverage'] = [
            'name'     => 'Patrol Coverage',
            'category' => 'network',
            'why'      => 'How much of each patrol actually got walked. A patrol that plans twelve hubs and reaches four is a calendar entry, not a monitoring round.',
            'definition' => [
                'dataset'  => 'patrol_visits',
                'group_by' => ['month', 'patrol_status'],
                'measures' => ['patrols', 'count', 'reached', 'not_reached', 'coverage_rate', 'attention', 'critical'],
                'sort' => 'month', 'dir' => 'desc',
                'date_field' => 'patrol_date', 'range' => 'last_365_days',
            ],
        ];
        $p['operator-network'] = [
            'name'     => 'Operator Network',
            'category' => 'network',
            'why'      => 'Where the operator base sits geographically and how many lines each area carries. Operators are MP TV\'s wholesale channel; this is the size and shape of it.',
            'definition' => [
                'dataset'  => 'operators',
                'group_by' => ['taluk', 'hub_name'],
                'measures' => ['count', 'active', 'stb_total', 'internet_total', 'lines_total', 'pon_total'],
                'sort' => 'lines_total', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['operator-size-mix'] = [
            'name'     => 'Operator Size Mix',
            'category' => 'network',
            'why'      => 'How concentrated the operator base is. If a handful of large operators carry most of the lines, losing one is a material event and the account coverage should reflect that.',
            'definition' => [
                'dataset'  => 'operators',
                'group_by' => ['size_band'],
                'measures' => ['count', 'lines_total', 'avg_lines', 'pon_total'],
                'sort' => 'size_band', 'dir' => 'asc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['operator-service-load'] = [
            'name'     => 'Service Incharge Load',
            'category' => 'network',
            'why'      => 'How many operators, and how many lines, each service incharge is carrying. An uneven split here is the reason some operators never get visited.',
            'definition' => [
                'dataset'  => 'operators',
                'group_by' => ['service_incharge'],
                'measures' => ['count', 'active', 'lines_total', 'hubs'],
                'sort' => 'lines_total', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];

        $p['operator-month-sheet'] = [
            'name'     => 'Operator Monthly Sheet',
'lede'     => 'One month, every operator, and everything the record and that month hold.',
            'category' => 'network',
            'why'      => 'One month, every operator, and everything the record holds about them — code, TCCL ID, contact, area, taluk, hub, service incharge, status and network size — with what that month actually did: tickets raised and resolved, truck rolls, boxes sold and swapped, money charged and settled, and what was still owed at month end. Change the month in the window and the whole sheet moves with it. The line counts are the figures on the record today; nothing in the schema versions them, which is why they say "now".',
            'definition' => [
                'dataset' => 'operator_months',
                'columns' => [
                    'month', 'operator_code', 'code', 'name', 'network_name', 'phone',
                    'area', 'taluk', 'hub_name', 'service_incharge', 'line_provider', 'status',
                    'stb_count', 'setup_box_count', 'internet_count',
                    'tic_lines', 'railwire_lines', 'bsnl_lines', 'other_lines', 'subscriber_base',
                    'live_at_month_end', 'month_event',
                    'tickets_raised', 'tickets_resolved', 'site_visits',
                    'sales', 'sale_value', 'box_replacements', 'charged', 'settled', 'closing_due',
                ],
                'sort' => 'name', 'dir' => 'asc',
                'date_field' => 'month', 'range' => 'this_month',
            ],
        ];
        $p['operator-base-by-month'] = [
            'name'     => 'Monthly Operator Base',
'lede'     => 'How many operators were live, added and lost, month by month.',
            'category' => 'network',
            'why'      => 'How the wholesale channel moved: how many operators were live at the end of each month, how many were added, activated and deactivated, and what each month was worth in service and sales. Operators are a master record with no month of their own, so this is read from created_at and the activation and deactivation dates — the record of what happened, rather than the status switch somebody flips by hand.',
            'definition' => [
                'dataset'  => 'operator_months',
                'group_by' => ['month'],
                'measures' => [
                    'count', 'live', 'added', 'activated', 'deactivated',
                    'tickets_raised', 'tickets_resolved', 'sales', 'sale_value', 'settled',
                ],
                'sort' => 'month', 'dir' => 'desc',
                'date_field' => 'month', 'range' => 'last_365_days',
            ],
        ];
        $p['operator-monthly-activity'] = [
            'name'     => 'Operator Monthly Activity',
'lede'     => 'One row per operator per month, for the months something happened.',
            'category' => 'network',
            'why'      => 'A year of months, one row per operator per month, showing only the months where something actually happened. This is the row an account manager reads before a visit: how much service that operator has needed, how fast it was fixed, what they bought, what was swapped, and what they still owe. Operators with a long run of quiet months are the ones nobody has spoken to.',
            'definition' => [
                'dataset' => 'operator_months',
                'columns' => [
                    'month', 'operator_code', 'name', 'area', 'hub_name', 'status',
                    'tickets_raised', 'tickets_resolved', 'site_visits', 'avg_fix_hours',
                    'sales', 'sale_value', 'box_replacements', 'cash_paid',
                    'charged', 'settled', 'closing_due',
                ],
                'filters' => [['field' => 'had_activity', 'op' => 'eq', 'value' => true]],
                // Month first, and the engine breaks the tie on the operator id,
                // so a (operator, month) row can never appear on two pages.
                'sort' => 'month', 'dir' => 'desc',
                'date_field' => 'month', 'range' => 'last_365_days',
            ],
        ];

        // ── Inventory & assets ───────────────────────────────────────────────
        $p['stock-out-with-staff'] = [
            'name'     => 'Staff Equipment',
            'category' => 'inventory',
            'why'      => 'Machines whose last movement was outward, with who has them. Stock that leaves and never comes back is written off silently; this is what makes it visible while it can still be recovered.',
            'definition' => [
                'dataset' => 'machine_movements',
                'columns' => ['moved_at', 'machine_code', 'make', 'serial_no', 'employee_name', 'ticket_number', 'purpose', 'hub_name'],
                'filters' => [['field' => 'direction', 'op' => 'eq', 'value' => 'out']],
                'sort' => 'moved_at', 'dir' => 'asc',
                'date_field' => 'moved_at', 'range' => 'all_time',
            ],
        ];
        $p['serial-mismatches'] = [
            'name'     => 'Serial Mismatches',
            'category' => 'inventory',
            'why'      => 'Inward entry checks the serial on the box against the serial on the record. A mismatch is either a typo in the register or a unit that was swapped somewhere along the way, and both are worth chasing on the day.',
            'definition' => [
                'dataset' => 'machine_movements',
                'columns' => ['moved_at', 'direction', 'machine_code', 'serial_no', 'verified_serial_no', 'serial_check', 'employee_name', 'ticket_number'],
                'filters' => [['field' => 'serial_check', 'op' => 'eq', 'value' => 'MISMATCH']],
                'sort' => 'moved_at', 'dir' => 'desc',
                'date_field' => 'moved_at', 'range' => 'last_365_days',
            ],
        ];
        $p['machine-maintenance-due'] = [
            'name'     => 'Maintenance Due',
            'category' => 'inventory',
            'why'      => 'Expiry and maintenance in one list. A box that expires in the field becomes a fault ticket a fortnight later, so this report is really a way of buying back truck rolls.',
            'definition' => [
                'dataset' => 'machines',
                'columns' => ['machine_code', 'make', 'model', 'status', 'hub_name', 'customer_name', 'expiry_date', 'days_to_expiry', 'next_maintenance_date', 'maintenance_state'],
                'filters' => [['field' => 'status', 'op' => 'ne', 'value' => 'scrapped']],
                'sort' => 'days_to_expiry', 'dir' => 'asc',
                'date_field' => 'expiry_date', 'range' => 'all_time',
            ],
        ];
        $p['machine-position'] = [
            'name'     => 'Hub Equipment Position',
            'category' => 'inventory',
            'why'      => 'Where the estate physically is and what state it is in. In stock against issued against under repair, per hub, is the answer to "can we connect anyone in this area this week".',
            'definition' => [
                'dataset'  => 'machines',
                'group_by' => ['hub_name', 'inventory_class'],
                'measures' => ['count', 'in_stock', 'issued', 'active', 'under_repair', 'expiring_30d', 'maintenance_overdue'],
                'sort' => 'count', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['stock-consumption'] = [
            'name'     => 'Material Usage',
            'category' => 'inventory',
            'why'      => 'What the field is actually using, and what it costs. Read against faults per hub it is the material cost of service; read alone it is the reorder list.',
            'definition' => [
                'dataset'  => 'stock_issues',
                'group_by' => ['product_name', 'category'],
                'measures' => ['count', 'qty_issued', 'qty_consumed', 'qty_returned', 'unaccounted', 'consumption_value'],
                'sort' => 'consumption_value', 'dir' => 'desc',
                'date_field' => 'issued_at', 'range' => 'this_month',
            ],
        ];
        $p['stock-outstanding'] = [
            'name'     => 'Unaccounted Material',
            'category' => 'inventory',
            'why'      => 'Issues still open, where what went out has been neither returned nor consumed. This is the shrinkage line, and it only becomes recoverable while somebody still remembers the job.',
            'definition' => [
                'dataset'  => 'stock_issues',
                'group_by' => ['employee_name'],
                'measures' => ['count', 'open_issues', 'qty_issued', 'unaccounted', 'avg_days_open'],
                'filters'  => [['field' => 'state', 'op' => 'eq', 'value' => 'Open']],
                'sort' => 'unaccounted', 'dir' => 'desc',
                'date_field' => 'issued_at', 'range' => 'all_time',
            ],
        ];
        $p['low-stock'] = [
            'name'     => 'Low Stock',
            'category' => 'inventory',
            'why'      => 'Items at or near zero. A stock-out turns a same-day fix into a second visit, which is the most expensive way an inventory problem can present itself.',
            'definition' => [
                'dataset' => 'products',
                'columns' => ['name', 'sku', 'category', 'unit', 'stock_qty', 'unit_price', 'stock_value', 'stock_state'],
                'filters' => [
                    ['field' => 'is_active',   'op' => 'eq', 'value' => 1],
                    ['field' => 'stock_state', 'op' => 'ne', 'value' => '2 In stock'],
                ],
                'sort' => 'stock_qty', 'dir' => 'asc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['purchase-pipeline'] = [
            'name'     => 'Purchase Pipeline',
            'category' => 'inventory',
            'why'      => 'Where requests are stuck and how long they have been there. A request sitting unapproved for three weeks is usually a stock-out being created in slow motion.',
            'definition' => [
                'dataset'  => 'purchase_requests',
                'group_by' => ['status', 'requested_by'],
                'measures' => ['count', 'open', 'estimated', 'avg_days_open'],
                'sort' => 'count', 'dir' => 'desc',
                'date_field' => 'request_date', 'range' => 'last_365_days',
            ],
        ];

        // The Reports page mirrors these primary modules. Each is intentionally
        // an unfiltered list, matching the module page rather than creating a
        // second dashboard with a different definition of the same data.
        $p['module-customers'] = [
            'name'     => 'Customers',
            'category' => 'base',
            'why'      => 'The customer register with connection, location and current service status.',
            'definition' => [
                'dataset' => 'customers',
                'columns' => ['customer_code', 'name', 'phone', 'area', 'hub_name', 'status', 'recharge_amount', 'connection_date'],
                'sort' => 'name', 'dir' => 'asc',
                'date_field' => 'connection_date', 'range' => 'all_time',
            ],
        ];
        $p['module-operators'] = [
            'name'     => 'Operators',
            'category' => 'network',
            'why'      => 'The operator register with location, hub, service status and line counts.',
            'definition' => [
                'dataset' => 'operators',
                'columns' => ['operator_code', 'name', 'area', 'taluk', 'hub_name', 'status', 'stb_count', 'internet_count'],
                'sort' => 'name', 'dir' => 'asc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['module-hubs'] = [
            'name'     => 'Hubs',
            'category' => 'network',
            'why'      => 'The hub register with coverage, staffing and open service work.',
            'definition' => [
                'dataset' => 'hubs',
                'columns' => ['hub_code', 'name', 'area', 'status', 'customers', 'operators', 'technicians', 'open_tickets'],
                'sort' => 'name', 'dir' => 'asc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['module-inventory'] = [
            'name'     => 'Inventory',
            'category' => 'inventory',
            'why'      => 'The item register with on-hand quantity, value and stock state.',
            'definition' => [
                'dataset' => 'products',
                'columns' => ['name', 'sku', 'category', 'unit', 'unit_price', 'stock_qty', 'stock_value', 'stock_state'],
                'sort' => 'name', 'dir' => 'asc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['module-sales'] = [
            'name'     => 'Sales',
            'category' => 'billing',
            'why'      => 'Every sales line with its operator, item, value and payment state.',
            'definition' => [
                'dataset' => 'sales',
                'columns' => array_values(array_filter([
                    'sold_on', 'sale_code', self::columnExists('mptv_sales', 'bill_number') ? 'bill_number' : null,
                    'operator_name', 'item', 'quantity', 'unit_price',
                    self::columnExists('mptv_sale_items', 'gst_rate') ? 'gst_rate' : null,
                    self::columnExists('mptv_sales', 'discount_amount') ? 'discount' : null,
                    self::columnExists('mptv_sale_items', 'gst_rate') ? 'gst_amount' : null,
                    'net_value', 'payment_state',
                ])),
                'sort' => 'sold_on', 'dir' => 'desc',
                'date_field' => 'sold_on', 'range' => 'all_time',
            ],
        ];
        $p['module-recharge'] = [
            'name'     => 'Recharge',
            'category' => 'billing',
            'why'      => 'The recharge register with customer, amount, due date and payment status.',
            'definition' => [
                'dataset' => 'recharges',
                'columns' => ['period_month', 'customer_name', 'customer_area', 'amount', 'status', 'period_due', 'paid_on'],
                'sort' => 'period_start', 'dir' => 'desc',
                'date_field' => 'period_start', 'range' => 'all_time',
            ],
        ];
        $p['module-employees'] = [
            'name'     => 'Employees',
            'category' => 'field',
            'why'      => 'The employee register with role, hub, contact and current status.',
            'definition' => [
                'dataset' => 'employees',
                'columns' => ['name', 'staff_role', 'designation', 'hub_name', 'phone', 'status'],
                'sort' => 'name', 'dir' => 'asc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];

        // One card per page in the sidebar, so the library is a map of the
        // system rather than a shortlist. Dashboards are left out — they are a
        // reading of the data, not a set of rows — and so is the System section,
        // which is configuration rather than a subject anybody reports on.
        $p['module-tickets'] = [
            'name'     => 'Tickets',
            'category' => 'service',
            'why'      => 'Every fault with its customer, hub, assignee and current state.',
            'definition' => [
                'dataset' => 'tickets',
                'columns' => ['ticket_number', 'title', 'customer_name', 'hub_name', 'technician', 'status', 'priority', 'created_at'],
                'sort' => 'ticket_number', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['module-trunk-links'] = [
            'name'     => 'Trunk Links',
            'category' => 'network',
            'why'      => 'The fibre backbone between hubs — length, type and which runs are down.',
            'definition' => [
                'dataset' => 'trunk_links',
                'columns' => ['link_code', 'name', 'from_hub', 'to_hub', 'fibre_type', 'length_km', 'status'],
                'sort' => 'link_code', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['module-patrols'] = [
            'name'     => 'Patrol Days',
            'category' => 'network',
            'why'      => 'What each patrol found at each hub, and the hubs nobody reached.',
            'definition' => [
                'dataset' => 'patrol_visits',
                'columns' => ['patrol_date', 'title', 'hub_name', 'hub_condition', 'visit_state', 'findings', 'led_by'],
                'sort' => 'patrol_date', 'dir' => 'desc',
                'date_field' => 'patrol_date', 'range' => 'all_time',
            ],
        ];
        $p['module-vendors'] = [
            'name'     => 'Vendors',
            'category' => 'inventory',
            'why'      => 'The supplier master — contact, location and payment terms.',
            'definition' => [
                'dataset' => 'vendors',
                'columns' => ['vendor_code', 'name', 'contact_person', 'phone', 'city', 'payment_terms', 'status'],
                'sort' => 'vendor_code', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['module-purchases'] = [
            'name'     => 'Purchases',
            'category' => 'inventory',
            'why'      => 'The procurement pipeline — what was asked for, what it cost, how long it sat.',
            'definition' => [
                'dataset' => 'purchase_requests',
                'columns' => ['pr_number', 'request_date', 'bill_no', 'requested_by', 'status', 'item_count', 'estimated_total', 'days_open'],
                'sort' => 'pr_number', 'dir' => 'desc',
                'date_field' => 'request_date', 'range' => 'all_time',
            ],
        ];
        $p['module-stock-issues'] = [
            'name'     => 'Stock Issues',
            'category' => 'inventory',
            'why'      => 'Material issued to the field — consumed, returned and still outstanding.',
            'definition' => [
                'dataset' => 'stock_issues',
                'columns' => ['issued_at', 'product_name', 'employee_name', 'qty_issued', 'qty_consumed', 'qty_returned', 'state'],
                'sort' => 'issued_at', 'dir' => 'desc',
                'date_field' => 'issued_at', 'range' => 'all_time',
            ],
        ];
        $p['module-assets'] = [
            'name'     => 'Assets',
            'category' => 'inventory',
            'why'      => 'Set-top boxes and equipment — where each one is and what expires.',
            'definition' => [
                'dataset' => 'machines',
                'columns' => ['machine_code', 'make', 'model', 'serial_no', 'status', 'hub_name', 'customer_name', 'expiry_date'],
                'sort' => 'machine_code', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['module-vehicles'] = [
            'name'     => 'Vehicles',
            'category' => 'field',
            'why'      => 'The fleet — which hub holds what, and whose papers are due.',
            'definition' => [
                'dataset' => 'vehicles',
                'columns' => ['registration', 'make', 'model', 'vehicle_type', 'hub_name', 'status', 'papers_state'],
                'sort' => 'registration', 'dir' => 'desc',
                'date_field' => 'created_at', 'range' => 'all_time',
            ],
        ];
        $p['module-movements'] = [
            'name'     => 'Movements',
            'category' => 'inventory',
            'why'      => 'Equipment in and out, and whether the serial matched on return.',
            'definition' => [
                'dataset' => 'machine_movements',
                'columns' => ['moved_at', 'direction', 'machine_code', 'make', 'employee_name', 'ticket_number', 'purpose'],
                'sort' => 'moved_at', 'dir' => 'desc',
                'date_field' => 'moved_at', 'range' => 'all_time',
            ],
        ];
        $p['module-asset-purchases'] = [
            'name'     => 'Asset Purchases',
            'category' => 'inventory',
            'why'      => 'The older capital bills, kept readable now that a purchase is a purchase request.',
            'definition' => [
                'dataset' => 'asset_purchases',
                'columns' => ['purchase_date', 'purchase_code', 'bill_no', 'vendor', 'description', 'quantity', 'amount', 'total'],
                'sort' => 'purchase_date', 'dir' => 'desc',
                'date_field' => 'purchase_date', 'range' => 'all_time',
            ],
        ];
        $p['module-operator-dues'] = [
            'name'     => 'Operator Dues',
            'category' => 'billing',
            'why'      => 'The operator ledger — charged, settled, and what is still outstanding.',
            'definition' => [
                'dataset' => 'operator_ledger',
                'columns' => ['entry_date', 'operator_name', 'operator_code', 'kind', 'direction', 'amount'],
                'sort' => 'entry_date', 'dir' => 'desc',
                'date_field' => 'entry_date', 'range' => 'all_time',
            ],
        ];
        $p['module-box-adjustments'] = [
            'name'     => 'Box Adjustments',
            'category' => 'billing',
            'why'      => 'Box swaps and cash in lieu — what came back and what was paid instead.',
            'definition' => [
                'dataset' => 'box_replacements',
                'columns' => ['replaced_on', 'operator_name', 'old_serial', 'new_machine', 'mode', 'cash_amount'],
                'sort' => 'replaced_on', 'dir' => 'desc',
                'date_field' => 'replaced_on', 'range' => 'all_time',
            ],
        ];
        $p['module-attendance'] = [
            'name'     => 'Attendance',
            'category' => 'field',
            'why'      => 'The daily register — presence, lateness and whether the clock-in was in bounds.',
            'definition' => [
                'dataset' => 'hr_attendance',
                'columns' => ['date', 'employee_name', 'staff_role', 'status', 'check_in', 'check_out', 'hours_worked', 'late_minutes'],
                'sort' => 'date', 'dir' => 'desc',
                'date_field' => 'date', 'range' => 'all_time',
            ],
        ];
        $p['module-leave'] = [
            'name'     => 'Leave Register',
            'category' => 'field',
            'why'      => 'Leave applied for and granted, and what is still awaiting a decision.',
            'definition' => [
                'dataset' => 'leave_requests',
                'columns' => ['employee_name', 'leave_type', 'start_date', 'end_date', 'requested_days', 'status'],
                'sort' => 'employee_name', 'dir' => 'desc',
                'date_field' => 'start_date', 'range' => 'all_time',
            ],
        ];
        $p['module-job-visits'] = [
            'name'     => 'Job Visits',
            'category' => 'field',
            'why'      => 'On-site sessions — hours on site and whether proof was uploaded.',
            'definition' => [
                'dataset' => 'job_visits',
                'columns' => ['date', 'employee_name', 'ticket_number', 'customer_name', 'check_in_time', 'check_out_time', 'hours_worked', 'proof_state'],
                'sort' => 'date', 'dir' => 'desc',
                'date_field' => 'date', 'range' => 'all_time',
            ],
        ];

        return $cache = $p;
    }

    /** One preset, with its key folded in, or null. */
    public static function preset(string $key): ?array
    {
        $p = self::presets()[$key] ?? null;
        return $p === null ? null : $p + ['key' => $key];
    }

    /** Presets as the library UI lists them — no definitions until one is opened. */
    /**
     * The one line a report card shows.
     *
     * `why` is written to be read once, inside the report, and says as much as
     * it needs to — several sentences of it for the bigger sheets. Printed whole
     * onto a card in a grid of forty-four, it buries the name it is under: the
     * library became a wall of paragraphs nobody scans.
     *
     * So a card gets the first sentence, which is written as the summary in
     * almost every case, and the handful whose first sentence is itself a
     * paragraph declare a `lede` of their own. The full `why` is still sent and
     * still shown, on the report itself, where there is room for it.
     */
    public static function lede(array $preset): string
    {
        if (!empty($preset['lede'])) return $preset['lede'];

        $why = trim((string)($preset['why'] ?? ''));
        if ($why === '') return '';

        // First sentence: a full stop followed by a space and a capital. Not a
        // bare '.', which would cut "1.5 hours" and "MP TV's" in half.
        if (preg_match('/^(.+?[.!?])\s+[A-Z(]/u', $why, $match)) {
            $why = $match[1];
        }

        // Backstop for a first sentence that is itself long. Cut on a word.
        //
        // preg with /u counts characters, so the cut lands between them. A
        // byte-wise substr would happily slice an em dash in half and print a
        // replacement character on the card.
        if (preg_match('/^(.{120,}?)\s/u', $why, $cut)) {
            $why = rtrim($cut[1], " ,;:\u{2014}-") . "\u{2026}";
        }
        return $why;
    }

    public static function presetIndex(): array
    {
        $out = [];
        foreach (self::presets() as $key => $p) {
            $ds = self::dataset($p['definition']['dataset']);
            $out[] = [
                'key'           => $key,
                'name'          => $p['name'],
                'category'      => $p['category'],
                'category_label'=> self::CATEGORIES[$p['category']] ?? $p['category'],
                'why'           => $p['why'],
                'lede'          => self::lede($p),
                'dataset'       => $p['definition']['dataset'],
                'dataset_label' => $ds['label'] ?? $p['definition']['dataset'],
                'module'        => $ds['module'] ?? null,
                'is_summary'    => !empty($p['definition']['group_by']),
            ];
        }
        return $out;
    }

    /**
     * Self-check, run by the controller in development.
     *
     * Every key in this file has to be an identifier, because the engine writes
     * it into a SELECT alias and a GROUP BY position. That is guaranteed today
     * by every key being typed by hand, and this makes it guaranteed by the
     * code — a future field called `count(*)` fails loudly at the catalogue
     * rather than quietly at the query.
     *
     * @return string[] problems found, empty when the catalogue is sound
     */
    public static function selfCheck(): array
    {
        $problems = [];
        foreach (self::datasets() as $dsKey => $ds) {
            if (!preg_match(self::KEY_PATTERN, $dsKey)) {
                $problems[] = "dataset key not an identifier: $dsKey";
            }
            foreach (['fields', 'measures', 'date_fields'] as $bag) {
                foreach ($ds[$bag] as $k => $_) {
                    if (!preg_match(self::KEY_PATTERN, (string)$k)) {
                        $problems[] = "$dsKey.$bag key not an identifier: $k";
                    }
                }
            }
            foreach ($ds['default_columns'] as $c) {
                if (!isset($ds['fields'][$c])) {
                    $problems[] = "$dsKey.default_columns names a missing field: $c";
                }
            }
            if (!isset($ds['date_fields'][$ds['default_date']])) {
                $problems[] = "$dsKey.default_date names a missing date field: {$ds['default_date']}";
            }
        }
        foreach (self::presets() as $key => $p) {
            $d  = $p['definition'];
            $ds = self::dataset($d['dataset'] ?? '');
            if ($ds === null) {
                $problems[] = "preset $key names an unknown dataset";
                continue;
            }
            if (!isset(self::CATEGORIES[$p['category']])) {
                $problems[] = "preset $key has an unknown category: {$p['category']}";
            }
            foreach (($d['columns'] ?? []) as $c) {
                if (!isset($ds['fields'][$c])) $problems[] = "preset $key column not in dataset: $c";
            }
            foreach (($d['group_by'] ?? []) as $g) {
                if (!isset($ds['fields'][$g]))           $problems[] = "preset $key group_by not in dataset: $g";
                elseif (($ds['fields'][$g]['group'] ?? true) === false) $problems[] = "preset $key groups on a non-groupable field: $g";
            }
            foreach (($d['measures'] ?? []) as $m) {
                if (!isset($ds['measures'][$m])) $problems[] = "preset $key measure not in dataset: $m";
            }
            foreach (($d['filters'] ?? []) as $f) {
                if (!isset($ds['fields'][$f['field']])) $problems[] = "preset $key filters on a missing field: {$f['field']}";
            }
            if (isset($d['date_field']) && !isset($ds['date_fields'][$d['date_field']])) {
                $problems[] = "preset $key names a missing date field: {$d['date_field']}";
            }
        }
        return $problems;
    }
}
