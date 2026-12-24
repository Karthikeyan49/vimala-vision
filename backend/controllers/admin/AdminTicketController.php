<?php
declare(strict_types=1);

/**
 * MP TV — Admin Ticket Controller (req.md §2)
 *
 * Ticket origin depends on customer type (§2.1):
 *   Direct Customer   → the customer calls the Field Technician, who raises it
 *   Operator Customer → the customer calls their Operator, who phones it through
 *                       to MP TV; staff raise it here. The Operator's own portal
 *                       was removed, so both branches of §2.1 land in this
 *                       controller. `operator_id` is still copied from the
 *                       customer, so the ticket records which Operator it came
 *                       from either way.
 *
 * Resolution type (§2.4):
 *   remote     → resolved by sending a code; marked solved by Executive Manager
 *   in_person  → technician sent to site; marked solved by the Field Technician
 *                only after GPS check-out + photo proof (§3.1)
 *
 * THE LIFECYCLE (migration 135):
 *
 *   open → assigned → accepted → in_progress → resolved → closed
 *
 * `assigned` is a name on a job, not agreement to it. Nothing starts until the
 * named Field Technician ACCEPTS from their own portal, and that acceptance is
 * what the §2.5 timers are measured against:
 *
 *   T1  not accepted within escalation_timer_1_minutes → level 1, L2 Technical
 *   T2  not resolved within escalation_timer_2_minutes
 *       OF REACHING L2                                 → level 2, L3 Lead
 *
 * Escalations reach L2 and L3 on their dashboard — GET /admin/tickets/escalated
 * is the queue behind that panel. That is the notification mechanism the owner
 * chose; there is deliberately no mail or SMS leg.
 *
 * GET    /admin/tickets                  — list (lifecycle, status, priority,
 *                                          customer_id, operator_id, hub_id,
 *                                          employee_id, resolution_type,
 *                                          belongs_to, search)
 * GET    /admin/tickets/pending-followup — today's pending follow-ups (§4.2/§4.3)
 * GET    /admin/tickets/escalated        — escalations awaiting MY role (§2.5)
 * POST   /admin/tickets/run-escalations  — escalation sweep (§2.5)
 * GET    /admin/tickets/{id}             — one ticket + notes + escalations
 * POST   /admin/tickets                  — create
 * PUT    /admin/tickets/{id}             — update / assign / resolve
 * DELETE /admin/tickets/{id}             — close
 * GET    /admin/tickets/{id}/notes       — timeline
 * POST   /admin/tickets/{id}/notes       — add note
 * POST   /admin/tickets/{id}/accept      — the assigned technician takes the job
 * POST   /admin/tickets/{id}/view        — stamp first_viewed_at   (stops timer 1)
 * POST   /admin/tickets/{id}/followup    — stamp followup_started_at (stops timer 2)
 * GET    /admin/tickets/{id}/suggest-technician — §9.3 nearest available tech
 */
class AdminTicketController
{
    /** Migration 194: structured type/work/provider fields. */
    private static function hasIntakeFields(): bool
    {
        static $has = null;
        if ($has !== null) return $has;
        try {
            $has = (int)(Database::fetch(
                "SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'tickets'
                    AND COLUMN_NAME IN ('ticket_type','work_type','internet_provider')"
            )['c'] ?? 0) === 3;
        } catch (Throwable $e) {
            $has = false;
        }
        return $has;
    }

    /** Whether migration 166 has run — trunk links exist and tickets can name one. */
    private static function hasTrunkLinks(): bool
    {
        static $has = null;
        if ($has === null) {
            try {
                $has = (int)(Database::fetch(
                    "SELECT COUNT(*) AS c FROM information_schema.tables
                      WHERE table_schema = DATABASE() AND table_name = 'mptv_trunk_links'"
                )['c'] ?? 0) > 0;
            } catch (\Throwable $e) {
                $has = false;
            }
        }
        return $has;
    }

    /**
     * Split in two so the list endpoint can hand ListQuery a FROM clause with
     * no select list attached — the row count must not drag these five joins'
     * columns along just to discard them. SELECT_BASE stays glued together for
     * every single-row read, which is most of this controller.
     */
    private const SELECT_COLUMNS = "t.*,
               c.name AS customer_name, c.customer_code, c.code AS customer_manual_code, c.phone AS customer_phone,
               c.address AS customer_address, c.area AS customer_area,
               c.latitude AS customer_lat, c.longitude AS customer_lng,
               o.name AS operator_name, o.operator_code, o.code AS operator_tccl, o.phone AS operator_phone,
               o.address AS operator_address, o.area AS operator_area,
               o.latitude AS operator_lat, o.longitude AS operator_lng,
               h.name AS hub_name,
               fh.name AS from_hub_name, th.name AS to_hub_name,
               e.name AS employee_name,
               m.machine_id AS machine_code, m.model AS machine_model";

    private const FROM_BASE = "FROM tickets t
          LEFT JOIN customers c ON c.id = t.customer_id AND c.tenant_id = t.tenant_id
          LEFT JOIN operators o ON o.id = t.operator_id AND o.tenant_id = t.tenant_id
          LEFT JOIN hubs      h ON h.id = t.hub_id      AND h.tenant_id = t.tenant_id
          LEFT JOIN hubs      fh ON fh.id = t.from_hub_id AND fh.tenant_id = t.tenant_id
          LEFT JOIN hubs      th ON th.id = t.to_hub_id   AND th.tenant_id = t.tenant_id
          LEFT JOIN employees e ON e.id = t.assigned_employee_id AND e.tenant_id = t.tenant_id
          LEFT JOIN machines  m ON m.id = t.machine_id  AND m.tenant_id = t.tenant_id";

    private const SELECT_BASE = 'SELECT ' . self::SELECT_COLUMNS . ' ' . self::FROM_BASE;

    /**
     * Two more joins that only a single-ticket read needs — who accepted the job
     * and who logged it.
     *
     * Kept OUT of FROM_BASE on purpose. The list endpoint hands FROM_BASE to
     * ListQuery, which reuses it for the COUNT(*), so anything added there is
     * paid for twice on every page of the board to answer a question the board
     * does not ask. The detail page asks it once.
     *
     * `users` is joined on user_id, not id — that is the primary key on that
     * table.
     */
    private const DETAIL_JOINS = "
          LEFT JOIN employees ae ON ae.id = t.accepted_by_employee_id AND ae.tenant_id = t.tenant_id
          LEFT JOIN users     ru ON ru.user_id = t.raised_by_user_id  AND ru.tenant_id = t.tenant_id";

    private const DETAIL_SELECT = 'SELECT ' . self::SELECT_COLUMNS
        . ", ae.name AS accepted_by_name, ru.name AS raised_by_name "
        . self::FROM_BASE . self::DETAIL_JOINS;

    /** Sortable columns — a whitelist keyed by what the client sends. */
    private const SORTABLE = [
        'created'   => 't.created_at',
        'number'    => 't.ticket_number',
        'title'     => 't.title',
        'customer'  => 'COALESCE(c.name, o.name)',
        'hub'       => 'h.name',
        'technician'=> 'e.name',
        'priority'  => "FIELD(t.priority, 'low', 'medium', 'high', 'urgent')",
        'status'    => 't.status',
        'escalation'=> 't.escalation_level',
        'accepted'  => 't.accepted_at',
        'resolved'  => 't.resolved_at',
    ];

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();
        $sql      = self::FROM_BASE . ' WHERE t.tenant_id = ?';
        $params   = [$tenantId];

        // §5 — a Field Technician's board is the jobs they are on (as the lead
        // or on the team, migration 207), never the company's. Applied before
        // the query filters so an `employee_id` in the query string cannot widen it.
        if ($ownId = Mptv::scopeToOwnEmployee($request)) {
            $sql .= ' AND ' . Mptv::onTicketSql('t');
            array_push($params, ...Mptv::onTicketParams($ownId));
        }

        if ($s = $request->query('status'))          { $sql .= ' AND t.status = ?';               $params[] = (string)$s; }
        if ($p = $request->query('priority'))        { $sql .= ' AND t.priority = ?';             $params[] = (string)$p; }
        if ($c = $request->query('customer_id'))     { $sql .= ' AND t.customer_id = ?';          $params[] = (int)$c; }
        if ($hb = $request->query('hub_id'))         { $sql .= ' AND t.hub_id = ?';               $params[] = (int)$hb; }
        // A technician's jobs include the ones they are on as part of a team.
        if ($e = $request->query('employee_id'))     {
            $sql .= ' AND ' . Mptv::onTicketSql('t');
            array_push($params, ...Mptv::onTicketParams((int)$e));
        }
        if ($r = $request->query('resolution_type')) { $sql .= ' AND t.resolution_type = ?';      $params[] = (string)$r; }
        // v2 §2.7 — report the board by what broke and which line it was on.
        if ($d = $request->query('defect_category')) { $sql .= ' AND t.defect_category = ?';      $params[] = (string)$d; }
        if ($l = $request->query('line_category'))   { $sql .= ' AND t.line_category = ?';        $params[] = (string)$l; }
        if ($request->query('self_assigned') !== null && $request->query('self_assigned') !== '') {
            $sql .= ' AND t.self_assigned = ?';
            $params[] = $request->query('self_assigned') === '1' ? 1 : 0;
        }

        /*
         * Migration 135 — the two states the board could not express.
         *
         * `awaiting_accept` is "a technician is named but has not agreed yet",
         * which is what escalation timer 1 runs against and what a dispatcher
         * chasing the field team actually wants to see. It is not a status
         * filter: it spans open and assigned.
         *
         * `escalated` is the same question the dashboard panel asks, so the
         * board and the panel cannot disagree about which tickets are late.
         */
        /*
         * The board's two panels (live / resolved).
         *
         * A ticket desk works one of two questions: what is still running, and
         * what is finished. Showing both in one list means every open job is
         * buried under months of closed ones, and the closed ones are the bulk.
         * `status` still narrows further INSIDE whichever panel is open — the
         * two are an AND, not alternatives.
         */
        if ($lifecycle = $request->query('lifecycle')) {
            if ($lifecycle === 'live') {
                $sql .= " AND t.status NOT IN ('resolved','closed')";
            } elseif ($lifecycle === 'resolved') {
                $sql .= " AND t.status IN ('resolved','closed')";
            } else {
                Response::error('lifecycle must be "live" or "resolved"', 422);
            }
        }

        if ($request->query('awaiting_accept') === '1') {
            $sql .= " AND t.accepted_at IS NULL AND t.status NOT IN ('resolved','closed')";
        }
        if ($request->query('escalated') === '1') {
            $sql .= " AND t.escalation_level > 0 AND t.status NOT IN ('resolved','closed')";
        }

        if ($from = $request->query('from')) { $sql .= ' AND DATE(t.created_at) >= ?'; $params[] = (string)$from; }
        if ($to   = $request->query('to'))   { $sql .= ' AND DATE(t.created_at) <= ?'; $params[] = (string)$to; }

        if ($st = $request->query('subject_type')) {
            if (!in_array($st, Mptv::TICKET_SUBJECTS, true)) {
                Response::error('Subject must be "customer" or "operator"', 422);
            }
            $sql .= ' AND t.subject_type = ?';
            $params[] = (string)$st;
        }
        if ($op = $request->query('operator_id')) { $sql .= ' AND t.operator_id = ?'; $params[] = (int)$op; }

        if ($q = $request->query('search')) {
            // Operator name and code included: an operator ticket has no
            // customer, so searching only customers made those tickets
            // unfindable by anything but their number.
            //
            // `o.code` is the TCCL ID and is listed separately from
            // `o.operator_code`. They are two different identifiers: the
            // operator_code is ours (OPR-0557), the TCCL ID is the one on the
            // client's own sheet and the one the desk actually quotes. Only
            // ours was searched, so typing the number an operator gives you
            // over the phone found nothing.
            $sql .= ' AND (t.ticket_number LIKE ? OR t.title LIKE ? OR c.name LIKE ?'
                  . ' OR o.name LIKE ? OR o.operator_code LIKE ? OR o.code LIKE ?)';
            $like = '%' . $q . '%';
            for ($i = 0; $i < 6; $i++) $params[] = $like;
        }

        [$rows, $pagination] = ListQuery::run(
            $request,
            self::SELECT_COLUMNS,
            $sql,
            $params,
            self::SORTABLE,
            'id',
            'desc'
        );

        // The page header states how many tickets are open and how many have
        // escalated. Those used to be counted from the fetched array, which was
        // correct only while the array was the whole table — with a page of 25
        // it would quietly have started reporting "25 open". Counted here over
        // the whole board instead, scoped the same way the list is: a
        // technician's header must not total the company's tickets.
        $boardParams = [$tenantId];
        $boardWhere  = 't.tenant_id = ?';
        if ($ownId = Mptv::scopeToOwnEmployee($request)) {
            $boardWhere .= ' AND ' . Mptv::onTicketSql('t');
            array_push($boardParams, ...Mptv::onTicketParams($ownId));
        }
        $board = Database::fetch(
            "SELECT SUM(CASE WHEN t.status NOT IN ('resolved','closed') THEN 1 ELSE 0 END) AS open_total,
                    SUM(CASE WHEN t.status IN ('resolved','closed') THEN 1 ELSE 0 END) AS resolved_total,
                    SUM(CASE WHEN t.escalation_level > 0
                              AND t.status NOT IN ('resolved','closed') THEN 1 ELSE 0 END) AS escalated_total
               FROM tickets t
              WHERE " . $boardWhere,
            $boardParams
        );

        // Counted over the whole board, NOT over the panel being shown — they
        // label the two tabs, so each has to state the size of the other one.
        $pagination['open_total']       = (int)($board['open_total'] ?? 0);
        $pagination['resolved_total']   = (int)($board['resolved_total'] ?? 0);
        $pagination['escalated_total']  = (int)($board['escalated_total'] ?? 0);

        Response::paginated($this->withTeams(array_map([$this, 'format'], $rows), $tenantId), $pagination);
    }

    /**
     * GET /admin/tickets/changes?since=<Y-m-d H:i:s> — what has moved since then.
     *
     * ## Why this exists
     *
     * A ticket board has to keep up with the desk next to it and with the
     * technician in the field: a status that only changes when somebody presses
     * reload is a status nobody trusts. Production is shared hosting — no
     * websockets, no long-lived connections, no persistent PHP process — so the
     * mechanism can only be polling, and the only question left is what a poll
     * costs. The screens used to answer that by re-fetching the entire ticket
     * table every twenty seconds, seven joins and all, per open tab.
     *
     * This is the cheap version of the same question. When nothing has changed
     * — which is what almost every poll finds — the whole response is the
     * counts and a clock reading, one indexed aggregate over `tickets`, and the
     * client patches nothing. Only rows that actually moved are sent, and they
     * are sent through `format()` in the same shape the list endpoint uses, so
     * the client can drop a changed row straight over the one it is holding
     * with no second, half-populated ticket shape to keep in step.
     *
     * ## The cursor is the DATABASE's clock, never the browser's
     *
     * `since` is not a time the client invents: it is `server_time` handed back
     * from the previous poll, echoed verbatim. `updated_at` is a MySQL
     * `timestamp`, so a browser clock a minute fast would silently skip a
     * minute of changes, and a browser in another timezone would skip hours.
     *
     * `server_time` is deliberately reported one second BEHIND `NOW()`, and the
     * comparison is `>=` rather than `>`. `updated_at` has one-second
     * granularity, so a write landing in the same second as this request would
     * otherwise fall in the gap between two polls and never be reported at all.
     * The overlap re-sends at most one second of rows; applying a change twice
     * is a no-op, missing one is a bug.
     *
     * ## Scope and honesty about limits
     *
     * `Mptv::scopeToOwnEmployee` is applied first and to both queries, so a
     * field technician's feed and counts are their own jobs, exactly as their
     * list is. A caller that has been away long enough to exceed the row cap
     * gets `truncated: true` and is expected to re-fetch its list properly
     * rather than be handed a partial picture that looks complete.
     *
     * Creations and deletions are NOT in `changed` — a row that did not exist
     * before, or does not exist now, cannot be diffed. `counts` is what reveals
     * them: a caller compares them against what it is holding and re-fetches
     * when they disagree. That is why the counts are here at all, and why
     * `awaiting_accept` uses the same predicate as the `awaiting_accept=1` list
     * filter — a header that disagrees with the filter under it is worse than
     * no header.
     */
    public function changes(Request $request): void
    {
        $tenantId    = Database::tenantId();
        $scopeSql    = '';
        $scopeParams = [];

        // §5 — before anything else, and on BOTH queries: a technician's feed
        // and their counts have to agree with their list.
        if ($ownId = Mptv::scopeToOwnEmployee($request)) {
            $scopeSql    = ' AND ' . Mptv::onTicketSql('t');
            $scopeParams = Mptv::onTicketParams($ownId);
        }

        /*
         * One aggregate, read BEFORE the changed rows so the cursor can never
         * be later than the newest row this response carries.
         *
         * The predicates are copied from index() rather than re-invented:
         * `awaiting_accept` is "not accepted and not finished", which spans
         * open and assigned and is what the board's filter means.
         */
        $summary = Database::fetch(
            "SELECT DATE_SUB(NOW(), INTERVAL 1 SECOND) AS server_time,
                    COUNT(*) AS total,
                    SUM(CASE WHEN t.status NOT IN ('resolved','closed') THEN 1 ELSE 0 END) AS open_total,
                    SUM(CASE WHEN t.status IN ('resolved','closed') THEN 1 ELSE 0 END) AS resolved_total,
                    SUM(CASE WHEN t.escalation_level > 0
                              AND t.status NOT IN ('resolved','closed') THEN 1 ELSE 0 END) AS escalated_total,
                    SUM(CASE WHEN t.accepted_at IS NULL
                              AND t.status NOT IN ('resolved','closed') THEN 1 ELSE 0 END) AS awaiting_accept_total
               FROM tickets t
              WHERE t.tenant_id = ?" . $scopeSql,
            array_merge([$tenantId], $scopeParams)
        );

        $changed   = [];
        $truncated = false;

        $since = trim((string)($request->query('since') ?? ''));
        if ($since !== '') {
            $stamp = strtotime($since);
            if ($stamp === false) {
                Response::error('since must be a date and time in Y-m-d H:i:s form', 422);
            }

            // Asking for one more than the cap is how we learn there was more,
            // without a second COUNT(*) over the same range.
            $cap  = 200;
            $rows = Database::fetchAll(
                self::SELECT_BASE . ' WHERE t.tenant_id = ?' . $scopeSql
                . ' AND t.updated_at >= ? ORDER BY t.updated_at ASC LIMIT ' . ($cap + 1),
                array_merge([$tenantId], $scopeParams, [date('Y-m-d H:i:s', $stamp)])
            );
            if (count($rows) > $cap) {
                $truncated = true;
                $rows      = array_slice($rows, 0, $cap);
            }
            $changed = $this->withTeams(array_map([$this, 'format'], $rows), $tenantId);
        }

        Response::success([
            'server_time' => (string)($summary['server_time'] ?? date('Y-m-d H:i:s', time() - 1)),
            'changed'     => $changed,
            'truncated'   => $truncated,
            'counts'      => [
                'total'           => (int)($summary['total'] ?? 0),
                'open'            => (int)($summary['open_total'] ?? 0),
                'resolved'        => (int)($summary['resolved_total'] ?? 0),
                'escalated'       => (int)($summary['escalated_total'] ?? 0),
                'awaiting_accept' => (int)($summary['awaiting_accept_total'] ?? 0),
            ],
        ]);
    }

    /**
     * req.md §4.2 / §4.3 — every login shows today's pending follow-ups, flashing
     * in danger style. "Pending follow-up" = an unresolved ticket that has either
     * already escalated or is past its follow-up window.
     */
    public function pendingFollowup(Request $request): void
    {
        $tenantId = Database::tenantId();
        $timer1   = Mptv::acceptTimerMinutes();

        /*
         * "Pending follow-up" now means the same thing the escalation sweep
         * means, one step earlier: an unresolved ticket that has already
         * escalated, or whose acceptance deadline has passed with nobody having
         * accepted it. It used to key off followup_started_at, which a manager
         * could stamp from a desk — so a job no technician had touched dropped
         * off this alert the moment somebody in the office clicked a button.
         */
        $sql = self::SELECT_BASE . "
             WHERE t.tenant_id = ?
               AND t.status NOT IN ('resolved','closed')
               AND (
                     t.escalation_level > 0
                  OR (t.accepted_at IS NULL
                      AND COALESCE(
                            t.accept_due_at,
                            DATE_ADD(COALESCE(t.assigned_at, t.created_at), INTERVAL ? MINUTE)
                          ) <= NOW())
                   )
             ORDER BY t.escalation_level DESC, t.created_at ASC";

        $params = [$tenantId, $timer1];
        // §5 — same scoping as index(): a technician is shown their own overdue
        // jobs, not everyone's. The clause goes before ORDER BY.
        if ($ownId = Mptv::scopeToOwnEmployee($request)) {
            $sql = str_replace(
                ' ORDER BY t.escalation_level',
                ' AND ' . Mptv::onTicketSql('t') . ' ORDER BY t.escalation_level',
                $sql
            );
            array_push($params, ...Mptv::onTicketParams($ownId));
        }

        // An alert list: the most urgent first, and never the whole backlog in
        // one answer — thousands of open tickets ran it out of memory on three
        // years of data (checklist 4.1). The Tickets list pages through the rest.
        $rows = Database::fetchAll($sql . ' LIMIT 200', $params);
        Response::success($this->withTeams(array_map([$this, 'format'], $rows), $tenantId));
    }

    public function show(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(self::DETAIL_SELECT . ' WHERE t.id = ? AND t.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$row) Response::error('Ticket not found', 404);

        // §5 — a technician may only open a ticket they are on (lead or team).
        // 404 rather than 403: a 403 confirms the ticket exists, which is itself a leak.
        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId && !Mptv::isOnTicket($row, $ownId)) {
            Response::error('Ticket not found', 404);
        }

        // Which named trunk this fault is on. Fetched separately rather than
        // joined into SELECT_COLUMNS: that constant is shared by every read in
        // this controller, and a join to a table a database has not created yet
        // would break all of them instead of quietly omitting one name.
        $row['trunk_link_name'] = null;
        if (!empty($row['trunk_link_id']) && self::hasTrunkLinks()) {
            $link = Database::fetch(
                'SELECT name, link_code FROM mptv_trunk_links WHERE id = ? AND tenant_id = ? LIMIT 1',
                [(int)$row['trunk_link_id'], $tenantId]
            );
            $row['trunk_link_name'] = $link['name'] ?? null;
            $row['trunk_link_code'] = $link['link_code'] ?? null;
        }

        $data = $this->withTeams([$this->format($row)], $tenantId)[0];
        $data['notes'] = Database::fetchAll(
            'SELECT * FROM ticket_notes WHERE ticket_id = ? AND tenant_id = ? ORDER BY created_at ASC',
            [$id, $tenantId]
        );
        $data['escalations'] = Database::fetchAll(
            'SELECT * FROM ticket_escalations WHERE ticket_id = ? AND tenant_id = ? ORDER BY created_at ASC',
            [$id, $tenantId]
        );
        $data['attendance'] = Database::fetchAll(
            'SELECT a.*, e.name AS employee_name
               FROM attendance_logs a
               LEFT JOIN employees e ON e.id = a.employee_id AND e.tenant_id = a.tenant_id
              WHERE a.ticket_id = ? AND a.tenant_id = ? ORDER BY a.check_in_time ASC',
            [$id, $tenantId]
        );

        Response::success($data);
    }

    /**
     * §5.2 — the ticket lifecycle is split across roles rather than stacked.
     * L1 raises and cannot diagnose; L2 diagnoses and resolves and cannot
     * raise; L3 and admin do everything. An admin user (user_type = admin,
     * carrying no employee record) is never constrained here.
     */
    /**
     * §5 — a technician may only touch a ticket assigned to them.
     *
     * show() and index() already enforce this on the read side, but the write
     * side did not: `id` is a plain integer in the path, so a technician could
     * rewrite the resolution notes, priority or completion photo of a ticket
     * somebody else serviced, mark it viewed (which stops the §2.5 timer the
     * escalation sweep depends on), or read its whole note history — all on
     * tickets show() would have refused them. requireTicketAction() answers
     * "may this role do this verb"; this answers "on THIS ticket".
     *
     * 404 rather than 403, the same choice show() makes: a 403 confirms the
     * ticket exists, which is itself the leak. Managers and admins are unscoped
     * — scopeToOwnEmployee() returns null for them — so nothing changes there.
     */
    private function requireOwnTicket(Request $request, array $ticket): void
    {
        $ownId = Mptv::scopeToOwnEmployee($request);
        // On the job means the lead or anyone on its team (migration 207).
        if ($ownId && !Mptv::isOnTicket($ticket, $ownId)) {
            Response::error('Ticket not found', 404);
        }
    }

    private function requireTicketAction(Request $request, string $action): void
    {
        if ((string)($request->user['user_type'] ?? '') !== 'employee') {
            return;
        }
        $role = Mptv::actorRole($request);
        if (!StaffAccess::mayDoTicketAction($role, $action)) {
            Response::error(StaffAccess::ticketActionRefusal($role, $action), 403);
        }
    }

    public function store(Request $request): void
    {
        $this->requireTicketAction($request, 'raise');

        /*
         * The raising window is a RULE now, not a label.
         *
         * It used to record a verdict and let the write through — a ticket at
         * 02:00 was accepted, badged "Outside hours" and left out of the
         * response KPI. The client wants it refused instead, so this is the
         * first thing store() does: before any field is validated, before a
         * ticket number is allocated, before a technician is notified.
         *
         * Checked here and nowhere else because store() is the only way a
         * ticket comes into existence — the technician portal lost its raise
         * verb, so there is no second door to guard.
         *
         * `within_window` below still exists and is still written. Every ticket
         * raised before this rule kept whatever verdict it was given, and the
         * response-time average still excludes those; from here on new tickets
         * can only ever be inside the window, so it settles at 1.
         */
        if (!Mptv::withinTicketWindow()) {
            Response::error(
                'Tickets can only be raised between ' . Mptv::ticketWindowLabel()
                . '. It is ' . date('H:i') . ' now. An administrator can change these hours in Settings.',
                422
            );
        }

        $body     = $request->body();
        $tenantId = Database::tenantId();
        // A Field Technician can raise only a job they have found themselves;
        // this is the write-side counterpart to the technician portal's
        // already-scoped reads. Managers stay unscoped and keep their normal
        // ticket-creation flow.
        $ownEmployeeId = Mptv::scopeToOwnEmployee($request);
        $isFieldTechnician = Mptv::actorRole($request) === 'field_technician';
        if ($isFieldTechnician && $ownEmployeeId === null) {
            Response::error('Your technician profile is not linked to this login.', 403);
        }

        // Title is derived further down because the form has no summary field.
        // Endpoint names are preferred when present, then the description.
        $title = trim((string)($body['title'] ?? ''));

        // A technician's own job can be a standalone field finding — it does
        // not need a customer or operator selected before the fault is safely
        // recorded. The job is anchored to the technician's hub instead.
        $selfAssigned = !empty($body['self_assigned']) ? 1 : 0;

        /*
         * Who the ticket is about — migration 131.
         *
         * The Help Desk takes calls from operators as well as customers, and
         * until now the only place to put an operator's complaint was some
         * customer record. `subject_type` says which of the two ids is real;
         * the other stays NULL.
         *
         * Both branches resolve to the same three facts — a hub, and a
         * latitude/longitude for the technician suggestion — so everything
         * downstream is unchanged. Defaults to 'customer' so an older client
         * that sends only customer_id keeps working.
         */
        $subjectType = (string)($body['subject_type'] ?? 'customer');
        if (!in_array($subjectType, Mptv::TICKET_SUBJECTS, true)) {
            Response::error('Subject must be "customer" or "operator"', 422);
        }

        $customerId = 0;
        $operatorId = 0;
        $standaloneSelfAssigned = $isFieldTechnician
            && $selfAssigned
            && $subjectType === 'customer'
            && (int)($body['customer_id'] ?? 0) <= 0;

        if ($standaloneSelfAssigned) {
            $employeeSubject = Database::fetch(
                'SELECT hub_id FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1',
                [$ownEmployeeId, $tenantId]
            );
            if (!$employeeSubject) Response::error('Your technician profile could not be found.', 403);
            // `subject_type` retains its existing customer/operator schema
            // value, while a NULL subject id explicitly means standalone.
            $subject = [
                'hub_id'    => $employeeSubject['hub_id'],
                'latitude'  => null,
                'longitude' => null,
            ];
        } elseif ($subjectType === 'operator') {
            $operatorId = (int)($body['operator_id'] ?? 0);
            if ($operatorId <= 0) Response::error('Operator is required', 422);

            $subject = Database::fetch(
                'SELECT id, name, code, hub_id, latitude, longitude, status
                   FROM operators WHERE id = ? AND tenant_id = ? LIMIT 1',
                [$operatorId, $tenantId]
            );
            if (!$subject) Response::error('Operator not found', 404);
            if ($subject['status'] !== 'active') {
                Response::error('Cannot raise a ticket for an inactive operator', 409);
            }
        } else {
            $customerId = (int)($body['customer_id'] ?? 0);
            if ($customerId <= 0) Response::error('Customer is required', 422);

            $subject = Database::fetch(
                'SELECT id, name, hub_id, latitude, longitude, status
                   FROM customers WHERE id = ? AND tenant_id = ? LIMIT 1',
                [$customerId, $tenantId]
            );
            if (!$subject) Response::error('Customer not found', 404);
            if ($subject['status'] !== 'active') {
                Response::error('Cannot raise a ticket for an inactive customer', 409);
            }
        }

        $customer = $subject;   // the rest of this method only needs hub + coords

        $resolutionType = (string)($body['resolution_type'] ?? 'remote');
        if (!in_array($resolutionType, Mptv::RESOLUTION_TYPES, true)) {
            Response::error('Resolution Type must be "remote" or "in_person"', 422);
        }

        /*
         * The MP TV backbone operator is a special subject.
         *
         * A fault reported against MP TV's own operator (matched by its stable
         * code, with the historical row id as a fallback) is main-line work. The
         * desk chooses its routing hub and may optionally choose a named trunk;
         * it does not enter separate From and To hubs for this operator.
         */
        $isMptvOperator = $subjectType === 'operator' && Mptv::isBackboneOperator($subject);

        /*
         * From and To remain optional metadata. Ordinary subjects can enter
         * them directly. MEN POWER tickets use the chosen routing hub and may
         * inherit both endpoints from a named trunk link; the desk no longer
         * enters separate From and To fields there.
         */
        $fromHubId = (int)($body['from_hub_id'] ?? 0);
        $toHubId   = (int)($body['to_hub_id'] ?? 0);
        $fromHub   = null;
        $toHub     = null;

        /*
         * A named trunk link (migration 166) IS the pair of hubs, so it supplies
         * them rather than sitting alongside them. The two ids are still written
         * on the row: every existing query, report and escalation rule reads
         * from_hub_id / to_hub_id, and they keep working without knowing links
         * exist — the same approach migration 150 took with hub_id.
         *
         * The link WINS over anything the client also sent. Letting a posted hub
         * override it would produce a ticket that names one trunk and points at
         * another stretch of line.
         */
        $trunkLinkId = (int)($body['trunk_link_id'] ?? 0);
        if ($trunkLinkId > 0) {
            $link = self::hasTrunkLinks()
                ? Database::fetch(
                    'SELECT id, name, from_hub_id, to_hub_id, status FROM mptv_trunk_links
                      WHERE id = ? AND tenant_id = ? LIMIT 1',
                    [$trunkLinkId, $tenantId]
                )
                : null;
            if (!$link) Response::error('Trunk link not found', 404);
            $fromHubId = (int)$link['from_hub_id'];
            $toHubId   = (int)$link['to_hub_id'];
        }

        if ($fromHubId > 0 && $toHubId > 0 && $fromHubId === $toHubId) {
            Response::error('From and To hubs must be different', 422);
        }
        if ($fromHubId > 0) {
            $fromHub = Database::fetch('SELECT id, name FROM hubs WHERE id = ? AND tenant_id = ? LIMIT 1', [$fromHubId, $tenantId]);
            if (!$fromHub) Response::error('From hub not found', 404);
        }
        if ($toHubId > 0) {
            $toHub = Database::fetch('SELECT id, name FROM hubs WHERE id = ? AND tenant_id = ? LIMIT 1', [$toHubId, $tenantId]);
            if (!$toHub) Response::error('To hub not found', 404);
        }

        /*
         * CASCADE C2 — for a normal ticket the hub is copied from the SUBJECT,
         * never taken from the request; both a customer and an operator carry
         * one.
         *
         * The line operator is the exception: line work is not tied to the hub
         * its operator record happens to sit in, so the desk picks any routing
         * hub by hand. A named trunk can still supply endpoint metadata.
         */
        if ($isMptvOperator) {
            $hubId = (int)($body['hub_id'] ?? 0);
            if ($hubId <= 0) Response::error('Hub is required', 422);
            $chosenHub = Database::fetch('SELECT id FROM hubs WHERE id = ? AND tenant_id = ? LIMIT 1', [$hubId, $tenantId]);
            if (!$chosenHub) Response::error('Hub not found', 404);
        } else {
            $hubId = (int)$subject['hub_id'];
            /*
             * A customer may have no hub on record (migration 176 made it
             * optional; 615 live customers have none), but a ticket's hub is a
             * foreign key that 0 cannot satisfy — so raising a ticket for one
             * of them died on the constraint as a 500. A hub the desk chose on
             * the form is honoured; otherwise the desk is told what to fix.
             */
            if ($hubId <= 0) {
                $given = (int)($body['hub_id'] ?? 0);
                if ($given > 0 && Database::fetch('SELECT id FROM hubs WHERE id = ? AND tenant_id = ? LIMIT 1', [$given, $tenantId])) {
                    $hubId = $given;
                }
            }
            if ($hubId <= 0) {
                Response::error(
                    ($subject['name'] ?? 'This customer') . ' has no hub on record. Set their hub on the customer, '
                        . 'then raise the ticket again.',
                    422
                );
            }
        }

        $machineId = isset($body['machine_id']) ? (int)$body['machine_id'] : 0;
        if ($standaloneSelfAssigned && $machineId > 0) {
            Response::error('A standalone self-assigned job cannot have a customer asset attached.', 422);
        }
        if ($machineId > 0) {
            $machine = Database::fetch('SELECT id FROM machines WHERE id = ? AND tenant_id = ? LIMIT 1', [$machineId, $tenantId]);
            if (!$machine) Response::error('Asset not found', 404);
        }

        /*
         * Who raised it — INFERRED, never sent.
         *
         * There was a "Raised by" dropdown on the form. It let whoever was
         * signed in record somebody else as the origin of the call, which makes
         * the field worthless for the one question it exists to answer, and it
         * asked the Help Desk to state a fact the server already knew. The
         * signed-in user's role IS the answer.
         */
        $raisedBy = Mptv::actorRole($request);
        if (!in_array($raisedBy, Mptv::RAISED_BY, true)) $raisedBy = 'admin';

        // v2 §2.7 — which line the fault is on. Drives who gets assigned, so it
        // is recorded on the ticket rather than inferred from the customer: a
        // customer on a Local Line can still report a Main Line fault.
        if ($isMptvOperator) {
            // A backbone fault is always on the main line — the form offers no
            // other choice, and the server holds the same line so a crafted
            // request cannot file one as sub/local.
            $lineCategory = 'main_line';
        } else {
            $lineCategory = (string)($body['line_category'] ?? '');
            if ($lineCategory !== '' && !in_array($lineCategory, Mptv::LINE_CATEGORIES, true)) {
                Response::error('Line category must be one of: ' . implode(', ', Mptv::LINE_CATEGORIES), 422);
            }
        }

        $ticketType = trim((string)($body['ticket_type'] ?? ''));
        $workType   = trim((string)($body['work_type'] ?? ''));
        if (mb_strlen($ticketType) > 60) Response::error('Ticket type cannot be longer than 60 characters', 422);
        if (mb_strlen($workType) > 100) Response::error('Work cannot be longer than 100 characters', 422);

        $internetProvider = trim((string)($body['internet_provider'] ?? ''));
        if ($lineCategory === 'internet') {
            $providers = ['TICK', 'BSNL', 'RailWire'];
            $matched = array_values(array_filter($providers, static fn(string $p): bool => strcasecmp($p, $internetProvider) === 0));
            if ($matched === []) Response::error('Choose the internet provider: TICK, BSNL or RailWire', 422);
            $internetProvider = $matched[0];
        } else {
            $internetProvider = '';
        }

        // The form has no summary field, so derive the title from the endpoint
        // hubs when available, then from the first description line.
        if ($title === '') {
            $lineLabel = $lineCategory !== ''
                ? ucfirst(str_replace('_', ' ', $lineCategory))
                : 'Line';
            $firstLine = trim((string)(strtok((string)($body['description'] ?? ''), "\n") ?: ''));

            if ($fromHub && $toHub) {
                $title = $lineLabel . ' — ' . $fromHub['name'] . ' → ' . $toHub['name'];
            } elseif ($firstLine !== '') {
                $title = mb_substr($firstLine, 0, 80);
            } else {
                // Last resort. `title` is NOT NULL and is what every list, the
                // technician's phone and the push notification show, so it can
                // never come out empty.
                $who = trim((string)($subject['name'] ?? ''));
                $title = ($who !== '' ? $who . ' — ' : '') . 'fault reported';
            }
        }

        /*
         * The Help Desk may name the technician while raising the ticket.
         *
         * The owner's flow is "L1 raises AND assigns", so making them save the
         * ticket and then reopen it to assign is a second trip for one thought.
         * Optional: leave it blank and the ticket is raised unassigned exactly
         * as before.
         *
         * Same rule as the assign path in update(): only an active Field
         * Technician can hold a job, and naming one starts the acceptance clock
         * here rather than at some later edit.
         */
        $assignEmpId = (int)($body['assigned_employee_id'] ?? 0);
        // Migration 207 — a TEAM. `technician_ids` is the whole team in order,
        // its first entry the lead; the lead is what assigned_employee_id holds
        // and what the acceptance clock runs against. An older client that sends
        // only assigned_employee_id is a team of one.
        $teamIds = $this->teamIds($body);
        if ($teamIds !== null) $assignEmpId = $teamIds[0] ?? 0;
        $crewIds = $teamIds !== null ? array_slice($teamIds, 1) : [];
        // Self-assignment is gone from the technician portal, and with it the
        // one create path a technician had. The role no longer carries 'raise'
        // so requireTicketAction() above already refuses them; this stands as
        // the second lock, on the branch that used to let them through.
        if ($isFieldTechnician) {
            Response::error('Field Technicians cannot raise tickets. Ask the Help Desk (L1) to log it.', 403);
        }
        $assignedAt  = null;
        $acceptDueAt = null;
        if ($assignEmpId > 0) {
            /*
             * A remote fix is finished from the office, so it has no field
             * technician. Allowing one would start the acceptance clock against
             * somebody whose portal tells them, correctly, that this ticket is
             * not theirs to accept — and the timer would then escalate a job
             * nobody was ever meant to go out on.
             */
            if ($resolutionType === 'remote') {
                Response::error('A remote fix is completed from the office — it takes no field technician.', 422);
            }
            $emp = Database::fetch(
                'SELECT id, name, status, staff_role FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1',
                [$assignEmpId, $tenantId]
            );
            if (!$emp) {
                Response::error('The technician chosen for this ticket was not found', 404);
            }
            if ($emp['status'] !== 'active') {
                Response::error('Cannot assign an inactive employee', 409);
            }
            if (($emp['staff_role'] ?? '') !== 'field_technician') {
                Response::error('Only a Field Technician can be assigned a job. ' . $emp['name'] . ' is not one.', 422);
            }
            $assignedAt  = date('Y-m-d H:i:s');
            $acceptDueAt = date('Y-m-d H:i:s', time() + (Mptv::acceptTimerMinutes() * 60));
        }
        // The rest of the team answers to the same rule as the lead.
        $crew = array_map(fn (int $cid): array => $this->requireFieldTechnician($cid, $tenantId), $crewIds);
        $parentId     = (int)($body['parent_ticket_id'] ?? 0);
        if ($parentId > 0) {
            $parent = Database::fetch('SELECT id FROM tickets WHERE id = ? AND tenant_id = ? LIMIT 1', [$parentId, $tenantId]);
            if (!$parent) Response::error('The ticket this was found on does not exist', 404);
        }

        // A machine belongs to a customer, so it can only be attached to a
        // customer ticket. Silently ignoring it on an operator ticket would
        // leave a machine id pointing at somebody else's box.
        if ($subjectType === 'operator' && $machineId > 0) {
            Response::error('An asset belongs to a customer — it cannot be attached to an operator ticket', 422);
        }

        // Always true from here — store() refuses the request at the top when
        // it is not (see the note there). Kept as a real read rather than a
        // hardcoded 1 so that relaxing the rule later needs no change here, and
        // so the row records what was actually checked.
        $withinWindow = Mptv::withinTicketWindow();

        $ticketRow = [
            'tenant_id'         => $tenantId,
            'subject_type'      => $subjectType,
            'customer_id'       => $customerId > 0 ? $customerId : null,
            'operator_id'       => $operatorId > 0 ? $operatorId : null,
            'hub_id'            => $hubId,
            'from_hub_id'       => $fromHubId > 0 ? $fromHubId : null,
            'to_hub_id'         => $toHubId > 0 ? $toHubId : null,
            'machine_id'        => $machineId > 0 ? $machineId : null,
            'title'             => $title,
            'description'       => trim((string)($body['description'] ?? '')),
            'resolution_type'   => $resolutionType,
            'priority'          => in_array($body['priority'] ?? '', Mptv::TICKET_PRIORITIES, true) ? $body['priority'] : 'medium',
            'status'            => $assignEmpId > 0 ? 'assigned' : 'open',
            'raised_by'         => $raisedBy,
            'raised_by_user_id' => (int)($request->user['user_id'] ?? 0) ?: null,
            'escalation_level'  => 0,
            'line_category'     => $lineCategory !== '' ? $lineCategory : null,
            'self_assigned'     => $selfAssigned,
            // Decided once, here, by the window in force at this moment
            // (migration 180). Recomputing it on read meant no report could
            // filter on it, and meant editing the hours in Settings silently
            // relabelled every ticket ever raised.
            'within_window'     => $withinWindow ? 1 : 0,
            // Assigned at creation when L1 named a technician; the accept timer
            // runs from assigned_at, so both are stamped together or not at all.
            'assigned_employee_id' => $assignEmpId > 0 ? $assignEmpId : null,
            'assigned_at'          => $assignedAt,
            'accept_due_at'        => $acceptDueAt,
            'parent_ticket_id'  => $parentId > 0 ? $parentId : null,
        ];

        // Which named trunk this fault is on, when it is on one. Added only when
        // the column exists: passing a key for a column a database has not got
        // yet would make every ticket insert fail, not just a trunk one.
        if ($trunkLinkId > 0 && self::hasTrunkLinks()) {
            $ticketRow['trunk_link_id'] = $trunkLinkId;
        }
        if (self::hasIntakeFields()) {
            $ticketRow['ticket_type'] = $ticketType !== '' ? $ticketType : null;
            $ticketRow['work_type'] = $workType !== '' ? $workType : null;
            $ticketRow['internet_provider'] = $internetProvider !== '' ? $internetProvider : null;
        }

        [$id] = Mptv::insertWithCode('tickets', 'ticket_number', 'TKT', $tenantId, $ticketRow);

        // The rest of the team, after the ticket exists to point at.
        if ($crewIds !== []) {
            $this->replaceCrew($id, $tenantId, $crewIds, $request);
        }

        // CASCADE C18 — open the timeline with who raised it and why.
        Mptv::logTicketNote(
            $id,
            'Ticket raised (' . $resolutionType . ') by ' . str_replace('_', ' ', $raisedBy) . '.'
            . ($selfAssigned ? ' Self-assigned — found while on another job.' : '')
            . ($crew !== [] ? ' Also on the job: ' . implode(', ', array_column($crew, 'name')) . '.' : '')
            . ($withinWindow ? '' : ' Raised outside the ' . Mptv::ticketWindowLabel() . ' window — excluded from response KPI.'),
            Mptv::actorName($request)
        );

        $data = $this->fetchOne($id, $tenantId);

        // The technician just created this job, so notifying their own device
        // is noise. Office assignment and reassignment notifications still run —
        // to the lead and to everybody on the team.
        if ($assignEmpId > 0 && !$selfAssigned) {
            foreach (array_merge([$assignEmpId], $crewIds) as $notifyId) {
                WebPush::sendJobAssigned(
                    $tenantId,
                    $notifyId,
                    $id,
                    (string)$data['ticket_number'],
                    (string)$data['title'],
                    $data['hub_name'] ?? null,
                );
            }
        }

        // CASCADE C3 — §9.3: suggest a technician from the customer's hub, else
        // the nearest hub by shortest path. Advisory only; assignment stays manual.
        $data['suggested_technician'] = Mptv::suggestTechnician(
            $tenantId,
            $hubId,
            $customer['latitude'] !== null ? (float)$customer['latitude'] : null,
            $customer['longitude'] !== null ? (float)$customer['longitude'] : null
        );

        Response::success($data, 'Ticket created', 201);
    }

    public function update(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $ticket = Database::fetch('SELECT * FROM tickets WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$ticket) Response::error('Ticket not found', 404);
        $this->requireOwnTicket($request, $ticket);

        // DOMAIN R-closed: a closed ticket is terminal. Reopening is a separate,
        // deliberate action — not a side effect of an edit.
        if ($ticket['status'] === 'closed' && ($body['status'] ?? '') !== 'closed') {
            Response::error('This ticket is closed and can no longer be edited.', 409);
        }

        // Moving a resolved ticket back into play is the same class of act as
        // closing it, and belongs to L3 rather than to whoever resolved it.
        if ($ticket['status'] === 'resolved'
            && isset($body['status'])
            && !in_array((string)$body['status'], ['resolved', 'closed'], true)) {
            $this->requireTicketAction($request, 'close');
        }

        $updates = [];
        $newAssignmentEmployeeId = null;
        foreach (['title', 'description', 'work_notes', 'resolution_notes'] as $f) {
            if (isset($body[$f])) $updates[$f] = trim((string)$body[$f]);
        }
        if (isset($updates['title']) && $updates['title'] === '') {
            Response::error('Title cannot be empty', 422);
        }
        if (isset($body['priority']) && in_array($body['priority'], Mptv::TICKET_PRIORITIES, true)) {
            $updates['priority'] = $body['priority'];
        }
        if (isset($body['resolution_type'])) {
            if (!in_array($body['resolution_type'], Mptv::RESOLUTION_TYPES, true)) {
                Response::error('Resolution Type must be "remote" or "in_person"', 422);
            }
            $updates['resolution_type'] = $body['resolution_type'];
        }
        if (array_key_exists('proof_image_path', $body)) {
            $updates['proof_image_path'] = trim((string)$body['proof_image_path']) ?: null;
        }

        // v2 §2.7 — what actually caused it. Free text against a settings-backed
        // option list, so "Custom Add, saved for reuse" needs no enum change.
        if (array_key_exists('defect_category', $body)) {
            $updates['defect_category'] = trim((string)$body['defect_category']) ?: null;
        }
        if (array_key_exists('line_category', $body)) {
            $lc = trim((string)$body['line_category']);
            if ($lc !== '' && !in_array($lc, Mptv::LINE_CATEGORIES, true)) {
                Response::error('Line category must be one of: ' . implode(', ', Mptv::LINE_CATEGORIES), 422);
            }
            $updates['line_category'] = $lc ?: null;
        }
        if (self::hasIntakeFields()) {
            foreach (['ticket_type' => 60, 'work_type' => 100] as $field => $limit) {
                if (!array_key_exists($field, $body)) continue;
                $value = trim((string)$body[$field]);
                if (mb_strlen($value) > $limit) Response::error(str_replace('_', ' ', ucfirst($field)) . " cannot be longer than {$limit} characters", 422);
                $updates[$field] = $value !== '' ? $value : null;
            }

            $effectiveLine = (string)($updates['line_category'] ?? $ticket['line_category'] ?? '');
            if ($effectiveLine === 'internet') {
                $provider = trim((string)($body['internet_provider'] ?? $ticket['internet_provider'] ?? ''));
                $providers = ['TICK', 'BSNL', 'RailWire'];
                $matched = array_values(array_filter($providers, static fn(string $p): bool => strcasecmp($p, $provider) === 0));
                if ($matched === []) Response::error('Choose the internet provider: TICK, BSNL or RailWire', 422);
                $updates['internet_provider'] = $matched[0];
            } elseif (array_key_exists('line_category', $body) || array_key_exists('internet_provider', $body)) {
                $updates['internet_provider'] = null;
            }
        }

        // ── The team (migration 207) ─────────────────────────────────────────
        // `technician_ids` is the whole team, lead first. It is turned into the
        // lead's assigned_employee_id for the block below — which owns every
        // rule about handing a job over — and the rest of the team is settled
        // after the write. Null means this request did not touch the team.
        $crewIds = null;
        if (array_key_exists('technician_ids', $body)) {
            $this->requireTicketAction($request, 'assign');
            $team = $this->teamIds($body) ?? [];
            $lead = $team[0] ?? 0;
            // Only a NEW lead is a reassignment. Re-sending the same lead with
            // a different team must not restart the acceptance deadline, which
            // is what passing it through the block below would do.
            if ($lead !== (int)($ticket['assigned_employee_id'] ?? 0)) {
                $body['assigned_employee_id'] = $lead;
            } else {
                unset($body['assigned_employee_id']);
            }
            $crewIds = array_slice($team, 1);
            foreach ($crewIds as $cid) $this->requireFieldTechnician($cid, $tenantId);
            if ($crewIds !== [] && ($updates['resolution_type'] ?? $ticket['resolution_type']) === 'remote') {
                Response::error('A remote fix is completed from the office — it takes no field technician.', 422);
            }
        }

        // ── Assignment ───────────────────────────────────────────────────────
        if (array_key_exists('assigned_employee_id', $body)) {
            $this->requireTicketAction($request, 'assign');
            $empId = (int)$body['assigned_employee_id'];
            if ($empId > 0) {
                $emp = Database::fetch(
                    'SELECT id, name, status, staff_role FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1',
                    [$empId, $tenantId]
                );
                if (!$emp) Response::error('Employee not found', 404);
                if ($emp['status'] !== 'active') Response::error('Cannot assign an inactive employee', 409);

                /*
                 * Only a Field Technician can be handed a job.
                 *
                 * Nothing checked the role, so any active employee — an
                 * accountant, a store keeper — could be assigned. The ticket then
                 * sat waiting for an acceptance that person has no screen to give:
                 * `accept` is a field_technician verb, and only /tech shows the
                 * button. The accept timer would run down and escalate a job that
                 * was never assignable in the first place.
                 */
                if (($emp['staff_role'] ?? '') !== 'field_technician') {
                    Response::error(
                        'Only a Field Technician can be assigned a job. ' . $emp['name'] . ' is not one.',
                        422
                    );
                }

                // Same reasoning as the role check above, for the other way a
                // ticket ends up waiting on an acceptance that will never come:
                // a remote fix is office work and has nobody to send.
                $assignResolution = $updates['resolution_type'] ?? $ticket['resolution_type'];
                if ($assignResolution === 'remote') {
                    Response::error('A remote fix is completed from the office — it takes no field technician.', 422);
                }

                $now = date('Y-m-d H:i:s');
                $updates['assigned_employee_id'] = $empId;
                $updates['assigned_at']          = $now;

                /*
                 * The acceptance clock starts HERE — migration 135.
                 *
                 * `accept_due_at` is written rather than derived so a later
                 * change to escalation_timer_1_minutes cannot move a deadline
                 * somebody was already working to, and so the technician can be
                 * shown a real time instead of "soon".
                 *
                 * A REASSIGNMENT to a different person clears the acceptance:
                 * the new technician has not agreed to anything, and leaving the
                 * old accepted_at in place would hand them a job that already
                 * looks accepted and silence the timer that is supposed to catch
                 * them ignoring it. Reassigning to the SAME person is a no-op on
                 * acceptance — that is a correction, not a handover.
                 */
                $wasAssignedTo = (int)($ticket['assigned_employee_id'] ?? 0);
                $isHandover    = $wasAssignedTo !== $empId;
                // Migration 207 — making the team member who already accepted the
                // job its lead hands over the lead, not the acceptance: they have
                // agreed to it, so the clock that waits for an agreement is done.
                $keepsAcceptance = $isHandover && !empty($ticket['accepted_at'])
                    && (int)($ticket['accepted_by_employee_id'] ?? 0) === $empId;
                $resetsAcceptance = $isHandover && !$keepsAcceptance;

                if ($isHandover) {
                    $newAssignmentEmployeeId = $empId;
                }

                if ($resetsAcceptance || empty($ticket['accepted_at'])) {
                    $updates['accept_due_at'] = Mptv::acceptDeadlineFrom($now);
                }
                if ($resetsAcceptance && !empty($ticket['accepted_at'])) {
                    $updates['accepted_at']             = null;
                    $updates['accepted_by_employee_id'] = null;
                    // A new technician has not accepted, so the resolve clock is
                    // void until they do — leaving it would escalate them for the
                    // previous holder's delay.
                    $updates['resolve_due_at']          = null;
                }

                // 'open' and a stale 'accepted' both become 'assigned': a named
                // technician who has not agreed yet is exactly what that means.
                $intended = (string)($body['status'] ?? $ticket['status']);
                if ($intended === 'open' || ($resetsAcceptance && in_array($intended, ['accepted', 'in_progress'], true))) {
                    $updates['status'] = 'assigned';
                }

                Mptv::logTicketNote(
                    $id,
                    $keepsAcceptance
                        ? $emp['name'] . ' now leads this job — they had already accepted it.'
                        : 'Assigned to ' . $emp['name'] . '. Accept by '
                          . date('d M Y, H:i', strtotime($updates['accept_due_at'] ?? $now))
                          . ' or it escalates to L2 Technical.',
                    Mptv::actorName($request)
                );
            } else {
                $updates['assigned_employee_id'] = null;
                // Nobody is on it, so there is nothing to accept and no deadline
                // to miss. Leaving a stale accept_due_at behind would escalate a
                // ticket against a technician who is no longer on it.
                $updates['accept_due_at']           = null;
                $updates['accepted_at']             = null;
                $updates['accepted_by_employee_id'] = null;
                $updates['resolve_due_at']          = null;
            }
        }

        // ── Status transitions ───────────────────────────────────────────────
        if (isset($body['status'])) {
            $newStatus = (string)$body['status'];
            if (!in_array($newStatus, Mptv::TICKET_STATUSES, true)) {
                Response::error('Status must be one of: ' . implode(', ', Mptv::TICKET_STATUSES), 422);
            }

            $resolutionType = $updates['resolution_type'] ?? $ticket['resolution_type'];

            /*
             * 'accepted' is not a status anybody may simply set — migration 135.
             *
             * The whole worth of the acceptance step is that it records a named
             * technician agreeing to a job. A PUT that could write the status
             * without writing accepted_at would produce a ticket that looks
             * accepted, has nobody's name against the acceptance, and has
             * silenced the timer that exists to catch precisely that. The one
             * door in is POST /admin/tickets/{id}/accept.
             */
            if ($newStatus === 'accepted' && empty($ticket['accepted_at']) && empty($updates['accepted_at'])) {
                Response::error(
                    'A job becomes "accepted" when the assigned Field Technician accepts it from their own jobs list — it cannot be set from here.',
                    409
                );
            }

            if ($newStatus === 'resolved' && $ticket['status'] !== 'resolved') {
                $this->requireTicketAction($request, 'resolve');
                $this->assertMayResolve($request, $ticket, $resolutionType, $body, $updates);
                $updates['resolved_at'] = date('Y-m-d H:i:s');
                Mptv::logTicketNote($id, 'Marked resolved (' . $resolutionType . ').', Mptv::actorName($request));
            }
            /*
             * Work cannot start on a job the assigned technician has not accepted.
             *
             * This was enforced only in the browser (TicketDetail's
             * canBeginOfficeWork), so a PUT straight to the API walked around the
             * acceptance step entirely — and with it the timer that escalates an
             * unaccepted job to L2. The condition deliberately matches the UI's:
             * a ticket with NO technician assigned is office work (a remote fix)
             * and may proceed; one that has been handed to a named technician
             * waits for that technician.
             */
            if (in_array($newStatus, ['in_progress', 'resolved'], true)
                && !empty($ticket['assigned_employee_id'])
                && empty($ticket['accepted_at'])
                && empty($updates['accepted_at'])
            ) {
                Response::error(
                    'This job is waiting for the assigned Field Technician to accept it. Work cannot start until they do.',
                    409
                );
            }

            if ($newStatus === 'in_progress' && empty($ticket['started_at'])) {
                $updates['started_at'] = date('Y-m-d H:i:s');
                // CASCADE C5 — work starting is the follow-up starting.
                if (empty($ticket['followup_started_at'])) {
                    $updates['followup_started_at'] = date('Y-m-d H:i:s');
                }
            }
            if ($newStatus === 'closed' && empty($ticket['closed_at'])) {
                $this->requireTicketAction($request, 'close');
                $updates['closed_at'] = date('Y-m-d H:i:s');
                Mptv::logTicketNote($id, 'Ticket closed.', Mptv::actorName($request));
            }

            $updates['status'] = $newStatus;
        }

        if (!empty($updates)) {
            Database::update('tickets', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        }

        // The rest of the team. A job nobody leads has no team either, and a
        // lead named the old way (assigned_employee_id alone) must not also sit
        // in the team — one person in two places is two places to disagree.
        $addedCrew = [];
        if (array_key_exists('assigned_employee_id', $updates) && $updates['assigned_employee_id'] === null) {
            $crewIds = [];
        }
        if ($crewIds !== null) {
            $change = $this->replaceCrew($id, $tenantId, $crewIds, $request);
            $addedCrew = $change['added'];
            if ($change['added'] !== [] || $change['removed'] !== []) {
                $names = array_column(Mptv::ticketCrews([$id], $tenantId)[$id] ?? [], 'name');
                Mptv::logTicketNote(
                    $id,
                    $names !== [] ? 'Also on the job now: ' . implode(', ', $names) . '.' : 'Only the lead is on this job now.',
                    Mptv::actorName($request)
                );
            }
        } elseif (!empty($updates['assigned_employee_id']) && Mptv::hasTicketTeam()) {
            Database::execute(
                'DELETE FROM ticket_technicians WHERE ticket_id = ? AND tenant_id = ? AND employee_id = ?',
                [$id, $tenantId, (int)$updates['assigned_employee_id']]
            );
        }

        $updated = $this->fetchOne($id, $tenantId);
        $notify = $newAssignmentEmployeeId !== null ? [$newAssignmentEmployeeId] : [];
        foreach (array_unique(array_merge($notify, $addedCrew)) as $notifyId) {
            WebPush::sendJobAssigned(
                $tenantId,
                (int)$notifyId,
                $id,
                (string)$updated['ticket_number'],
                (string)$updated['title'],
                $updated['hub_name'] ?? null,
            );
        }

        Response::success($updated, 'Ticket updated');
    }

    /**
     * Delete a ticket that should never have been raised.
     *
     * DELETE /admin/tickets/{id}
     *
     * ONLY UNTIL IT IS ACCEPTED. A wrong operator, a duplicate, a test entry —
     * caught in the minute after logging it, the honest fix is for it to not
     * exist, because a queue full of cancelled rows is a queue nobody trusts.
     * The moment a technician accepts, somebody has agreed to do work and the
     * ticket is a record of that: from there the way out is resolve or close,
     * which leave the history in place.
     *
     * This used to set status = 'closed' and report "Ticket closed", which is
     * not what DELETE means anywhere else in this API and left the mis-raised
     * ticket sitting in every report that counts closed work.
     *
     * `ticket_notes` and `ticket_escalations` are ON DELETE CASCADE, so they go
     * with it. Nothing else is: the checks below refuse rather than orphan.
     */
    public function destroy(Request $request): void
    {
        $this->requireTicketAction($request, 'delete');

        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $ticket = Database::fetch(
            'SELECT id, ticket_number, title, status, accepted_at, operator_id, customer_id
               FROM tickets WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$ticket) Response::error('Ticket not found', 404);

        // Two ways to be past the point of no return, and a ticket can be in the
        // second without the first if its status was moved by some other path.
        if (!empty($ticket['accepted_at']) || !in_array($ticket['status'], ['open', 'assigned'], true)) {
            Response::error(
                'This ticket has already been accepted, so it can no longer be deleted. Close it instead.',
                409
            );
        }

        /*
         * Nothing may be left pointing at a row that is about to vanish.
         *
         * These three carry a nullable ticket_id and NO foreign key, so the
         * database would not stop the delete — it would simply leave a GPS
         * session, a machine movement or a stock issue referring to a ticket
         * number that no longer resolves. None of them should exist before
         * acceptance; if one does, something happened here worth keeping and
         * refusing is the safe answer.
         */
        foreach ([
            'attendance_logs'   => 'a GPS visit',
            'machine_movements' => 'an asset movement',
            'stock_issues'      => 'a stock issue',
        ] as $table => $label) {
            $row = Database::fetch(
                "SELECT COUNT(*) AS n FROM `$table` WHERE ticket_id = ? AND tenant_id = ?",
                [$id, $tenantId]
            );
            if ((int)($row['n'] ?? 0) > 0) {
                Response::error(
                    'This ticket already has ' . $label . ' recorded against it and cannot be deleted. Close it instead.',
                    409
                );
            }
        }

        // A hard delete is the one thing here nothing can undo, so it is written
        // down before it happens. audit_log is otherwise only touched by denied
        // permissions, which would make a vanished ticket untraceable.
        try {
            Database::execute(
                'INSERT INTO audit_log (user_id, action, table_name, record_id, old_value, new_value, ip_address, created_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, NOW())',
                [
                    isset($request->user['user_id']) ? (int)$request->user['user_id'] : null,
                    'ticket_deleted',
                    'tickets',
                    $id,
                    // The whole row, because after the next statement it is the
                    // only copy of it that exists.
                    json_encode($ticket),
                    null,
                    $request->ip(),
                ]
            );
        } catch (Throwable $e) {
            // An audit table that is missing or full must not strand the desk
            // with a ticket it cannot remove.
            error_log('Ticket delete audit failed: ' . $e->getMessage());
        }

        Database::execute('DELETE FROM tickets WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        Response::success(null, 'Ticket ' . $ticket['ticket_number'] . ' deleted');
    }

    /**
     * The assigned Field Technician ACCEPTS the job — migration 135.
     *
     * POST /admin/tickets/{id}/accept
     *
     * This is the step the whole resolution flow waits on. Until it happens the
     * ticket is a name on a job, not work in progress, and escalation timer 1 is
     * running against it.
     *
     * WHO MAY CALL IT. Only the Field Technician the ticket is assigned to.
     * `accept` is in no other role's verb list, and scopeToOwnEmployee() returns
     * non-null only for a field_technician — so a manager, an admin, or a
     * technician holding somebody else's ticket id all stop here. That is
     * deliberate and it is the point: a timer measuring a team's response cannot
     * be stopped by the person the timer is about.
     *
     * Idempotent. A second accept returns the ticket unchanged rather than an
     * error — a double-tap on a phone at a customer's door is not a mistake
     * worth a red toast.
     */
    public function accept(Request $request): void
    {
        $this->requireTicketAction($request, 'accept');

        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        // Non-null ONLY for a field technician with a linked employee record;
        // null for the Help Desk, a manager or an admin.
        $ownId = Mptv::scopeToOwnEmployee($request);

        $ticket = Database::fetch(
            'SELECT id, ticket_number, status, assigned_employee_id, accepted_at, first_viewed_at
               FROM tickets WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$ticket) Response::error('Ticket not found', 404);

        if ($ownId !== null) {
            // A technician may only ever accept their OWN job. 404 rather than
            // 403, the same choice show() makes: a 403 confirms the ticket
            // exists, and which tickets exist is not this technician's to know.
            $this->requireOwnTicket($request, $ticket);
        }

        /*
         * The Help Desk can accept on the technician's behalf.
         *
         * The technician rings the desk to say they are taking it rather than
         * opening the app, and somebody has to be able to record that — without
         * it the job escalates over a phone call that already happened.
         *
         * There must still be a technician to accept FOR: accepting an
         * unassigned ticket would record an agreement nobody made.
         *
         * WORTH KNOWING: timer 1 measures the gap between assigning a job and
         * the technician agreeing to it, so a desk-side accept can stop that
         * clock without the technician having done anything. The ticket note
         * below names who actually pressed it, so the trail distinguishes the
         * two — but the SLA figure itself cannot tell them apart.
         */
        if ($ownId === null && empty($ticket['assigned_employee_id'])) {
            Response::error(
                'Assign a Field Technician first — there is nobody to accept this job for.',
                409
            );
        }

        if (in_array($ticket['status'], ['resolved', 'closed'], true)) {
            Response::error('This job is already ' . $ticket['status'] . ' — there is nothing to accept.', 409);
        }

        if (!empty($ticket['accepted_at'])) {
            Response::success($this->fetchOne($id, $tenantId), 'You have already accepted this job');
        }

        $now       = date('Y-m-d H:i:s');
        $onBehalf  = $ownId === null;
        $holder    = $ownId ?? (int)$ticket['assigned_employee_id'];
        $updates = [
            'accepted_at'             => $now,
            // The job belongs to the assigned technician either way. When the
            // desk accepts, it records the technician who holds the work, not
            // the person who pressed the button — that is in the note instead.
            'accepted_by_employee_id' => $holder,
            'status'                  => 'accepted',
            // The accept clock is done; the resolve clock starts. A job accepted
            // and then left unresolved past this escalates to L2 Technical
            // (Mptv::escalationSweep, migration 192).
            'resolve_due_at'          => Mptv::resolveDeadlineFrom($now),
        ];
        // Accepting is the strongest possible evidence the ticket has been seen.
        // Backfilling first_viewed_at keeps the older §2.5 reports honest for a
        // job whose technician accepted it without opening the detail page.
        if (empty($ticket['first_viewed_at'])) $updates['first_viewed_at'] = $now;

        Database::update('tickets', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        Mptv::logTicketNote(
            $id,
            $onBehalf
                ? 'Job accepted at the desk on the technician\'s behalf.'
                : 'Job accepted by the assigned technician.',
            Mptv::actorName($request)
        );

        Response::success($this->fetchOne($id, $tenantId), 'Job accepted');
    }

    /**
     * The escalations waiting on the SIGNED-IN role — §2.5, migration 135.
     *
     * GET /admin/tickets/escalated
     *
     * This is the queue behind the dashboard panel. The owner chose dashboard
     * visibility as the escalation mechanism rather than mail, SMS or a
     * notification bell, so this endpoint is the whole delivery leg: L2 signs in
     * and sees what fell through, L3 signs in and sees what L2 did not rescue.
     *
     * Which tickets a role sees is read from `ticket_escalations.notified_role`
     * rather than from a role→level table written a second time here. The sweep
     * decides who an escalation reaches (Mptv::ESCALATION_ROLES); this only asks
     * the trail who it reached. One authority, so the panel cannot disagree with
     * the notification that produced it.
     *
     * An admin sees every open escalation — nobody notifies the owner, so the
     * owner needs the unfiltered board.
     */
    public function escalationQueue(Request $request): void
    {
        $tenantId = Database::tenantId();
        $role     = Mptv::actorRole($request);
        $isAdmin  = $role === 'admin' || ($request->user['user_type'] ?? '') === 'admin';

        $sql = self::SELECT_BASE . "
               JOIN ticket_escalations x
                 ON x.ticket_id = t.id AND x.tenant_id = t.tenant_id AND x.level = t.escalation_level
              WHERE t.tenant_id = ?
                AND t.escalation_level > 0
                AND t.status NOT IN ('resolved','closed')";
        $params = [$tenantId];

        if (!$isAdmin) {
            $sql .= ' AND x.notified_role = ?';
            $params[] = $role;
        }

        // Level 2 above level 1, then oldest first inside each level: the two
        // questions a lead actually asks, in that order.
        $sql .= ' ORDER BY t.escalation_level DESC, t.created_at ASC LIMIT 100';

        $rows = $this->withTeams(array_map([$this, 'format'], Database::fetchAll($sql, $params)), $tenantId);

        $level1 = 0;
        $level2 = 0;
        foreach ($rows as $r) {
            if ($r['escalation_level'] >= 2) $level2++;
            elseif ($r['escalation_level'] === 1) $level1++;
        }

        Response::success([
            'role'            => $role,
            'role_label'      => Mptv::staffRoleLabel($role),
            'level_1'         => $level1,
            'level_2'         => $level2,
            'timer_1_minutes' => Mptv::acceptTimerMinutes(),
            'timer_2_minutes' => Mptv::resolveTimerMinutes(),
            'tickets'         => $rows,
        ]);
    }

    /** CASCADE C4 — §2.5 timer 1 stops the moment the ticket is first viewed. */
    public function markViewed(Request $request): void
    {
        $this->requireTicketAction($request, 'diagnose');

        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $ticket = Database::fetch('SELECT id, first_viewed_at, assigned_employee_id FROM tickets WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$ticket) Response::error('Ticket not found', 404);
        $this->requireOwnTicket($request, $ticket);

        // Idempotent — the FIRST view is the one that matters.
        if (empty($ticket['first_viewed_at'])) {
            Database::update('tickets', ['first_viewed_at' => date('Y-m-d H:i:s')], ['id' => $id, 'tenant_id' => $tenantId]);
            Mptv::logTicketNote($id, 'Ticket first viewed.', Mptv::actorName($request));
        }

        Response::success($this->fetchOne($id, $tenantId), 'Ticket marked as viewed');
    }

    /** CASCADE C5 — §2.5 timer 2 stops when follow-up starts. */
    public function startFollowup(Request $request): void
    {
        $this->requireTicketAction($request, 'diagnose');

        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $ticket = Database::fetch(
            'SELECT id, status, followup_started_at, first_viewed_at FROM tickets WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$ticket) Response::error('Ticket not found', 404);
        if (in_array($ticket['status'], ['resolved', 'closed'], true)) {
            Response::error('Cannot start follow-up on a ' . $ticket['status'] . ' ticket', 409);
        }

        if (empty($ticket['followup_started_at'])) {
            $now = date('Y-m-d H:i:s');
            $updates = ['followup_started_at' => $now];
            // Starting follow-up implies it has been seen.
            if (empty($ticket['first_viewed_at'])) $updates['first_viewed_at'] = $now;
            Database::update('tickets', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
            Mptv::logTicketNote($id, 'Follow-up started.', Mptv::actorName($request));
        }

        Response::success($this->fetchOne($id, $tenantId), 'Follow-up started');
    }

    /**
     * CASCADE C6 — the escalation sweep (req.md §2.5, reworked in migration 135).
     *
     * The flow the owner described, in two clauses:
     *
     *   Level 1  the assigned technician has not ACCEPTED within T1 minutes
     *            → the ticket becomes L2 Technical's, and appears on their
     *              dashboard the next time they sign in
     *   Level 2  it has then gone T2 minutes at level 1 WITHOUT BEING RESOLVED
     *            → it becomes the L3 Lead's
     *
     * WHY THIS IS NOT WHAT IT USED TO BE. The old sweep measured `first_viewed_at`
     * and `followup_started_at`. Both are desk actions: a manager opening the
     * page stopped a timer that was supposed to be measuring the field team's
     * response, and level 2 fired off `created_at` rather than off the moment the
     * ticket reached L2 — so a ticket that escalated to L2 thirty seconds before
     * the T2 mark gave L2 thirty seconds to resolve it. Both clauses now hang off
     * events the people they judge actually performed.
     *
     * Level 1 also covers a ticket nobody was ever put on: with no assignment the
     * deadline falls back to created_at + T1, which is the honest reading — a
     * complaint sitting unassigned past the window has failed the same promise as
     * one sitting unaccepted.
     *
     * ORDER. Level 1 runs FIRST, then level 2. A ticket that escalates to level 1
     * in this pass has escalated_at = now, so it cannot also reach level 2 in the
     * same pass — it gets its full T2 with L2, which is the rule.
     *
     * Idempotent by construction: `ticket_escalations` has a UNIQUE key on
     * (tenant, ticket, level, role) and `tickets.escalation_level` only ever
     * moves forward (DOMAIN R14). Safe from the dashboard on load, or from cron.
     */
    public function runEscalations(Request $request): void
    {
        $this->requireTicketAction($request, 'escalate');

        $raised = Mptv::escalationSweep(Database::tenantId());

        Response::success([
            'timer_1_minutes' => Mptv::acceptTimerMinutes(),
            'timer_2_minutes' => Mptv::resolveTimerMinutes(),
            'escalated'       => $raised,
        ], 'Escalation sweep complete');
    }

    /**
     * Finish the job in ONE call: photo + GPS + what was wrong.
     *
     * POST /admin/tickets/{id}/complete   (multipart: photo, latitude,
     * longitude, line_category, defect_category, resolution_notes)
     *
     * WHY THIS EXISTS. The portal used to walk a technician through six steps —
     * accept, GPS on, fix, photo, GPS off, mark solved — each its own tap and
     * its own request, on a phone, at a customer's door. The owner asked for two
     * things: accept the job, and take the photo. Everything the six steps
     * recorded still gets recorded; it is recorded from the one moment that
     * actually has evidence behind it, the photo.
     *
     * The GPS fix travels WITH the photo rather than being switched on earlier
     * and off later, because that is the only instant we can prove the
     * technician was there: a session opened an hour ago says where they were an
     * hour ago.
     *
     * Only the assigned technician, and only after they accepted — the same rule
     * the rest of the flow enforces.
     */
    public function completeWithPhoto(Request $request): void
    {
        $this->requireTicketAction($request, 'resolve');

        $tenantId = Database::tenantId();
        $id       = (int)$request->param('id');

        $ticket = Database::fetch(
            'SELECT id, ticket_number, status, resolution_type, assigned_employee_id, accepted_at
               FROM tickets WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$ticket) Response::error('Ticket not found', 404);
        if (in_array($ticket['status'], ['resolved', 'closed'], true)) {
            Response::error('This job is already finished', 409);
        }

        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId !== null) {
            // The lead or anyone on the team may finish it (migration 207).
            if (!Mptv::isOnTicket($ticket, $ownId)) {
                Response::error('That job is not assigned to you', 403);
            }
            if (empty($ticket['accepted_at'])) {
                Response::error('Accept the job before finishing it', 409);
            }
        }

        $lat = $request->input('latitude');
        $lng = $request->input('longitude');
        if ($lat === null || $lng === null || $lat === '' || $lng === '') {
            Response::error('Location is required — allow GPS access and try again', 422);
        }
        $lat = (float)$lat;
        $lng = (float)$lng;
        if ($lat < -90 || $lat > 90 || $lng < -180 || $lng > 180) {
            Response::error('Those coordinates are not on Earth', 422);
        }

        $lineCategory = trim((string)$request->input('line_category', ''));
        $category     = trim((string)$request->input('defect_category', ''));
        $notes        = trim((string)$request->input('resolution_notes', ''));
        // Checked before the upload is written, not after: a 422 raised once the
        // file is on disk leaves a photo no ticket will ever reference.
        if ($lineCategory !== '' && !in_array($lineCategory, Mptv::LINE_CATEGORIES, true)) {
            Response::error('Line category must be one of: ' . implode(', ', Mptv::LINE_CATEGORIES), 422);
        }

        if (empty($_FILES['photo']['name'])) {
            Response::error('A completion photo is required', 422);
        }
        // This deliberately does not trust the mobile compressor. The server
        // decodes, normalises, strips metadata and caps the final proof image
        // before it has a durable path in the ticket history.
        $stored = FileStore::putAttendanceProof($_FILES['photo']);
        $path   = (string)($stored['file_path'] ?? '');
        if ($path === '') Response::error('The photo could not be stored', 500);

        $now   = date('Y-m-d H:i:s');
        $empId = $ownId ?? (int)($ticket['assigned_employee_id'] ?? 0);

        // Where the visit happened, as a value a report can show. The GPS fix is
        // already proven at this instant (see the docblock); storing it as the
        // location_name is what puts it in the Job-visits "Location" column
        // instead of leaving that column blank on every row.
        $locationName = round($lat, 6) . ', ' . round($lng, 6);

        // Hours on the job: acceptance to completion, the only two moments this
        // flow records. Floored at zero and capped at a working day, so a ticket
        // accepted and finished across several days reports nothing rather than a
        // thirty-hour visit nobody believes — the "Hours" column then carries a
        // real duration where there is one, and stays blank where there is not.
        $hoursWorked = null;
        if (!empty($ticket['accepted_at'])) {
            $mins = (strtotime($now) - strtotime((string)$ticket['accepted_at'])) / 60;
            if ($mins > 0 && $mins <= 12 * 60) {
                $hoursWorked = round($mins / 60, 2);
            }
        }

        // One session that opens and closes at the photo. Written as a complete
        // visit rather than an open one, so nothing is left dangling if the
        // technician closes the app straight after.
        Database::insert('attendance_logs', [
            'tenant_id'        => $tenantId,
            'employee_id'      => $empId ?: null,
            'ticket_id'        => $id,
            'date'             => date('Y-m-d'),
            'check_in_time'    => $now,
            'check_out_time'   => $now,
            'check_in_lat'     => $lat,
            'check_in_lng'     => $lng,
            'check_out_lat'    => $lat,
            'check_out_lng'    => $lng,
            'location_name'    => $locationName,
            'hours_worked'     => $hoursWorked,
            'proof_image_path' => $path,
            'status'           => 'present',
            'method'           => 'gps_auto',
            'notes'            => $notes !== '' ? $notes : null,
        ]);

        $updates = [
            'status'           => 'resolved',
            'resolved_at'      => $now,
            'started_at'       => $ticket['status'] === 'in_progress' ? null : $now,
            'proof_image_path' => $path,
        ];
        // started_at is only stamped when nothing had started it yet.
        if ($updates['started_at'] === null) unset($updates['started_at']);
        if ($lineCategory !== '') $updates['line_category'] = $lineCategory;
        if ($category !== '')     $updates['defect_category'] = $category;
        if ($notes !== '')        $updates['resolution_notes'] = $notes;
        Database::update('tickets', $updates, ['id' => $id, 'tenant_id' => $tenantId]);

        Mptv::logTicketNote(
            $id,
            'Job finished on site'
                . ($lineCategory !== '' ? ' — ' . ucwords(str_replace('_', ' ', $lineCategory)) : '')
                . ($category !== '' ? ' — ' . $category : '') . '.'
                . ($notes !== '' ? ' ' . $notes : ''),
            Mptv::actorName($request)
        );

        Response::success($this->fetchOne($id, $tenantId), 'Job finished');
    }

    /** req.md §9.3 — nearest available technician for this ticket's customer. */
    public function suggestTechnician(Request $request): void
    {
        // The suggestion is an aid to ASSIGNING the job, and it is offered on
        // the ticket screen to whoever may assign. It was gated on 'diagnose',
        // which the Help Desk does not hold — and the Help Desk is who assigns,
        // so every ticket L1 opened asked for it and was refused.
        $this->requireTicketAction($request, 'assign');

        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(
            'SELECT t.hub_id, c.latitude, c.longitude
               FROM tickets t
               LEFT JOIN customers c ON c.id = t.customer_id AND c.tenant_id = t.tenant_id
              WHERE t.id = ? AND t.tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$row) Response::error('Ticket not found', 404);

        $tech = Mptv::suggestTechnician(
            $tenantId,
            (int)$row['hub_id'],
            $row['latitude']  !== null ? (float)$row['latitude']  : null,
            $row['longitude'] !== null ? (float)$row['longitude'] : null
        );

        if (!$tech) Response::success(null, 'No active field technician is available');
        Response::success($tech);
    }

    public function notes(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $ticket = Database::fetch('SELECT id, assigned_employee_id FROM tickets WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$ticket) Response::error('Ticket not found', 404);
        $this->requireOwnTicket($request, $ticket);

        Response::success(Database::fetchAll(
            'SELECT * FROM ticket_notes WHERE ticket_id = ? AND tenant_id = ? ORDER BY created_at ASC',
            [$id, $tenantId]
        ));
    }

    public function addNote(Request $request): void
    {
        $this->requireTicketAction($request, 'note');

        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $ticket = Database::fetch('SELECT id, assigned_employee_id FROM tickets WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$ticket) Response::error('Ticket not found', 404);
        $this->requireOwnTicket($request, $ticket);

        $note = trim((string)($body['note'] ?? ''));
        if ($note === '') Response::error('Note is required', 422);

        $noteId = Database::insert('ticket_notes', [
            'tenant_id'   => $tenantId,
            'ticket_id'   => $id,
            'author_name' => trim((string)($body['author_name'] ?? '')) ?: Mptv::actorName($request),
            'author_role' => in_array($body['author_role'] ?? '', ['admin', 'customer', 'employee'], true) ? $body['author_role'] : 'admin',
            'note'        => $note,
        ]);

        Response::success(
            Database::fetch('SELECT * FROM ticket_notes WHERE id = ? LIMIT 1', [$noteId]),
            'Note added',
            201
        );
    }

    // ── internals ────────────────────────────────────────────────────────────

    /**
     * req.md §2.4 + §3.1 (DOMAIN R6 / R7).
     *
     * remote     → Executive Manager or admin only.
     * in_person  → the assigned Field Technician (or admin), and only once GPS
     *              check-out has happened AND a photo has been uploaded.
     *
     * Adds `proof_image_path` to $updates when the attendance row carries one,
     * so the proof is visible on the ticket itself.
     */
    private function assertMayResolve(Request $request, array $ticket, string $resolutionType, array $body, array &$updates): void
    {
        $actorRole = Mptv::actorRole($request);
        $isAdmin   = $actorRole === 'admin' || ($request->user['user_type'] ?? '') === 'admin';

        if ($resolutionType === 'remote') {
            // §2.4 — resolving without a site visit is a desk decision, which
            // under the §5.2 model belongs to L2 Technical and above. A field
            // technician must still show proof of the visit.
            if (!$isAdmin && !in_array($actorRole, ['l2_technical', 'l3_lead'], true)) {
                Response::error('Only L2 Technical or an L3 Lead can mark a remote ticket solved.', 403);
            }
            return;
        }

        // in_person
        $ticketId = (int)$ticket['id'];

        $session = Database::fetch(
            'SELECT id, check_out_time, proof_image_path FROM attendance_logs
              WHERE ticket_id = ? AND tenant_id = ?
              ORDER BY id DESC LIMIT 1',
            [$ticketId, Database::tenantId()]
        );

        if (!$session) {
            Response::error(
                'An in-person ticket needs a GPS attendance session before it can be solved. '
                . 'The technician must check in at the customer location first.',
                409
            );
        }
        if (empty($session['check_out_time'])) {
            Response::error('GPS attendance is still ON — check out before marking this ticket solved.', 409);
        }

        $proof = trim((string)($body['proof_image_path'] ?? $session['proof_image_path'] ?? ''));
        if ($proof === '') {
            Response::error('Upload the completion photo before marking this in-person ticket solved.', 409);
        }
        if (empty($updates['proof_image_path'])) {
            $updates['proof_image_path'] = $proof;
        }

        if (!$isAdmin) {
            $actorEmployee = Database::fetch(
                'SELECT id FROM employees WHERE user_id = ? AND tenant_id = ? LIMIT 1',
                [(int)($request->user['user_id'] ?? 0), Database::tenantId()]
            );
            // The lead or anyone on the team (migration 207).
            if (!$actorEmployee || !Mptv::isOnTicket($ticket, (int)$actorEmployee['id'])) {
                Response::error('Only a Field Technician on this job can mark an in-person ticket solved.', 403);
            }
        }
    }

    /** Writes one escalation row. The UNIQUE key makes a repeat a no-op. */

    private function fetchOne(int $id, int $tenantId): array
    {
        $row = Database::fetch(self::DETAIL_SELECT . ' WHERE t.id = ? AND t.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        return $row ? $this->withTeams([$this->format($row)], $tenantId)[0] : [];
    }

    // ── The team on a ticket (migration 207) ─────────────────────────────────

    /**
     * `technician_ids` off a request body: the team in order, lead first, each
     * person once. Null when the body does not mention the team at all.
     */
    private function teamIds(array $body): ?array
    {
        if (!array_key_exists('technician_ids', $body)) return null;
        $raw = $body['technician_ids'];
        if ($raw === null || $raw === '') return [];
        if (!is_array($raw)) Response::error('technician_ids must be a list of technicians', 422);
        $ids = [];
        foreach ($raw as $value) {
            if (filter_var($value, FILTER_VALIDATE_INT) === false || (int)$value <= 0) {
                Response::error('Every technician on the team must be a positive id', 422);
            }
            $ids[(int)$value] = true;
        }
        if (count($ids) > 10) Response::error('A job can have at most 10 technicians on it', 422);
        return array_keys($ids);
    }

    /** An active Field Technician, or a refusal naming who is not one. */
    private function requireFieldTechnician(int $empId, int $tenantId): array
    {
        $emp = Database::fetch(
            'SELECT id, name, status, staff_role FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$empId, $tenantId]
        );
        if (!$emp) Response::error('A technician chosen for this ticket was not found', 404);
        if ($emp['status'] !== 'active') Response::error('Cannot add ' . $emp['name'] . ' — they are not active', 409);
        if (($emp['staff_role'] ?? '') !== 'field_technician') {
            Response::error('Only a Field Technician can be on a job. ' . $emp['name'] . ' is not one.', 422);
        }
        return $emp;
    }

    /**
     * Make the rest of the team exactly `$crewIds` (the lead is never in it).
     * Returns who was added and who was taken off, so the caller can notify and log.
     */
    private function replaceCrew(int $ticketId, int $tenantId, array $crewIds, Request $request): array
    {
        if (!Mptv::hasTicketTeam()) {
            if ($crewIds !== []) {
                Response::error('This server cannot hold a team on a ticket yet — run migration 207', 503);
            }
            return ['added' => [], 'removed' => []];
        }

        $current = array_map(
            static fn (array $r): int => (int)$r['employee_id'],
            Database::fetchAll(
                'SELECT employee_id FROM ticket_technicians WHERE ticket_id = ? AND tenant_id = ?',
                [$ticketId, $tenantId]
            )
        );
        $crewIds = array_values(array_unique(array_map('intval', $crewIds)));
        $added   = array_values(array_diff($crewIds, $current));
        $removed = array_values(array_diff($current, $crewIds));

        if ($removed !== []) {
            Database::execute(
                'DELETE FROM ticket_technicians WHERE ticket_id = ? AND tenant_id = ?
                    AND employee_id IN (' . implode(',', array_fill(0, count($removed), '?')) . ')',
                array_merge([$ticketId, $tenantId], $removed)
            );
        }
        $by = (int)($request->user['user_id'] ?? 0) ?: null;
        foreach ($added as $empId) {
            Database::insert('ticket_technicians', [
                'tenant_id'   => $tenantId,
                'ticket_id'   => $ticketId,
                'employee_id' => $empId,
                'added_by'    => $by,
            ]);
        }
        return ['added' => $added, 'removed' => $removed];
    }

    /**
     * Put the whole team on each formatted ticket: `technicians` (lead first,
     * flagged), `technician_ids` in the same order, and `team_size`. One query
     * for the whole page.
     */
    private function withTeams(array $rows, int $tenantId): array
    {
        $crews = Mptv::ticketCrews(array_column($rows, 'id'), $tenantId);
        foreach ($rows as &$row) {
            $team = [];
            if (!empty($row['assigned_employee_id'])) {
                $team[] = ['id' => (int)$row['assigned_employee_id'], 'name' => (string)($row['employee_name'] ?? ''), 'is_lead' => true];
            }
            foreach ($crews[(int)$row['id']] ?? [] as $member) {
                $team[] = $member + ['is_lead' => false];
            }
            $row['technicians']    = $team;
            $row['technician_ids'] = array_column($team, 'id');
            $row['team_size']      = count($team);
        }
        unset($row);
        return $rows;
    }

    /** A coordinate column that may be absent, NULL, or the string '0.00000000'. */
    private static function floatOrNull(mixed $v): ?float
    {
        return ($v === null || $v === '') ? null : (float)$v;
    }

    private function format(array $row): array
    {
        return [
            'id'                   => (int)$row['id'],
            'ticket_number'        => $row['ticket_number'],
            'subject_type'         => $row['subject_type'] ?? 'customer',
            'customer_id'          => $row['customer_id'] !== null ? (int)$row['customer_id'] : null,
            'customer_name'        => $row['customer_name']  ?? null,
            'customer_code'        => $row['customer_code']  ?? null,
            'customer_phone'       => $row['customer_phone'] ?? null,
            'operator_id'          => isset($row['operator_id']) && $row['operator_id'] !== null ? (int)$row['operator_id'] : null,
            'operator_name'        => $row['operator_name']  ?? null,
            'operator_code'        => $row['operator_code']  ?? null,
            // TCCL ID — the operator's public number, shown wherever a code is
            // displayed; operator_code (OPR-xxxx) stays for internal reference.
            'operator_tccl'        => ($row['operator_tccl'] ?? '') !== '' ? $row['operator_tccl'] : ($row['operator_code'] ?? null),
            'operator_phone'       => $row['operator_phone'] ?? null,
            /*
             * The subject, already resolved.
             *
             * Every consumer — the board, the detail page, the technician
             * portal, the CSV export — wants "who is this ticket about" and
             * none of them should have to branch on subject_type to find out.
             * Resolving it once here means adding a third kind of subject later
             * touches this method and nothing else.
             */
            'subject_name'         => ($row['subject_type'] ?? 'customer') === 'operator'
                                        ? ($row['operator_name'] ?? null)
                                        : ($row['customer_name'] ?? null),
            'subject_code'         => ($row['subject_type'] ?? 'customer') === 'operator'
                                        ? ((($row['operator_tccl'] ?? '') !== '') ? $row['operator_tccl'] : ($row['operator_code'] ?? null))
                                        : ((($row['customer_manual_code'] ?? '') !== '') ? $row['customer_manual_code'] : ($row['customer_code'] ?? null)),
            'subject_phone'        => ($row['subject_type'] ?? 'customer') === 'operator'
                                        ? ($row['operator_phone'] ?? null)
                                        : ($row['customer_phone'] ?? null),
            // Where the job actually is. The columns were joined but never
            // returned, which was survivable on a desktop board and useless in
            // the technician portal — "go and fix it" needs an address to go to
            // and coordinates to hand to a maps app. Falls back to the operator
            // for an operator ticket, which has no customer at all.
            'customer_address'     => $row['customer_address'] ?? $row['operator_address'] ?? null,
            'customer_area'        => $row['customer_area']    ?? $row['operator_area']    ?? null,
            'customer_lat'         => self::floatOrNull($row['customer_lat'] ?? null) ?? self::floatOrNull($row['operator_lat'] ?? null),
            'customer_lng'         => self::floatOrNull($row['customer_lng'] ?? null) ?? self::floatOrNull($row['operator_lng'] ?? null),
            'hub_id'               => (int)$row['hub_id'],
            'hub_name'             => $row['hub_name'] ?? null,
            /*
             * The stretch of line a backbone fault sits on.
             *
             * SELECT_COLUMNS has joined these two names since migration 150, but
             * format() never passed them on — so the detail page's "Line" field,
             * which is written to render only when from_hub_name is present,
             * has never once rendered. Adding them here is what makes it appear.
             */
            'from_hub_id'          => isset($row['from_hub_id']) && $row['from_hub_id'] !== null ? (int)$row['from_hub_id'] : null,
            'to_hub_id'            => isset($row['to_hub_id']) && $row['to_hub_id'] !== null ? (int)$row['to_hub_id'] : null,
            'from_hub_name'        => $row['from_hub_name'] ?? null,
            'to_hub_name'          => $row['to_hub_name'] ?? null,
            // The named trunk, when the fault was raised against one (166).
            'trunk_link_id'        => isset($row['trunk_link_id']) && $row['trunk_link_id'] !== null ? (int)$row['trunk_link_id'] : null,
            'trunk_link_name'      => $row['trunk_link_name'] ?? null,
            'trunk_link_code'      => $row['trunk_link_code'] ?? null,
            'machine_id'           => $row['machine_id'] !== null ? (int)$row['machine_id'] : null,
            'machine_code'         => $row['machine_code']  ?? null,
            'machine_model'        => $row['machine_model'] ?? null,
            'assigned_employee_id' => $row['assigned_employee_id'] !== null ? (int)$row['assigned_employee_id'] : null,
            'employee_name'        => $row['employee_name'] ?? null,
            'title'                => $row['title'],
            'description'          => $row['description'],
            'resolution_type'      => $row['resolution_type'],
            'priority'             => $row['priority'],
            'status'               => $row['status'],
            'raised_by'            => $row['raised_by'],
            'raised_by_user_id'    => $row['raised_by_user_id'] !== null ? (int)$row['raised_by_user_id'] : null,
            // Only the detail read joins `users`, so this is null on the board.
            'raised_by_name'       => $row['raised_by_name'] ?? null,
            'first_viewed_at'      => $row['first_viewed_at'],
            'followup_started_at'  => $row['followup_started_at'],
            // ── Acceptance (migration 135) ───────────────────────────────────
            // Null-coalesced throughout so a server that has the code but not
            // yet the migration degrades to "never accepted" instead of a
            // PHP notice on every ticket read.
            'accepted_at'          => $row['accepted_at'] ?? null,
            'accepted_by_employee_id' => isset($row['accepted_by_employee_id']) && $row['accepted_by_employee_id'] !== null
                                        ? (int)$row['accepted_by_employee_id'] : null,
            'accepted_by_name'     => $row['accepted_by_name'] ?? null,
            'accept_due_at'        => $row['accept_due_at'] ?? null,
            'escalated_at'         => $row['escalated_at']  ?? null,
            'escalation_level'     => (int)$row['escalation_level'],
            // v2 §2.7
            'line_category'        => $row['line_category']   ?? null,
            'defect_category'      => $row['defect_category'] ?? null,
            'self_assigned'        => (bool)($row['self_assigned'] ?? false),
            'parent_ticket_id'     => isset($row['parent_ticket_id']) && $row['parent_ticket_id'] !== null
                                        ? (int)$row['parent_ticket_id'] : null,
            // v2 §2.6 — the verdict recorded when the ticket was raised, not a
            // fresh reading of today's setting. A ticket's history must read
            // against the window that applied at the time, and moving the hours
            // in Settings must not rewrite what already happened. Older rows
            // predating migration 180 fall back to the old computation.
            'within_window'        => array_key_exists('within_window', $row) && $row['within_window'] !== null
                                        ? (bool)$row['within_window']
                                        : Mptv::withinTicketWindow($row['created_at'] ?? null),
            'proof_image_path'     => $row['proof_image_path'],
            'work_notes'           => $row['work_notes'],
            'resolution_notes'     => $row['resolution_notes'],
            'assigned_at'          => $row['assigned_at'],
            'started_at'           => $row['started_at'],
            'resolved_at'          => $row['resolved_at'],
            'closed_at'            => $row['closed_at'],
            'created_at'           => $row['created_at'],
            'updated_at'           => $row['updated_at'] ?? null,
        ];
    }
}
