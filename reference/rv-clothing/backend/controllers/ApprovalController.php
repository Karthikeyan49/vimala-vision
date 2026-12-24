<?php
declare(strict_types=1);

/**
 * The approvals queue (services/Approvals.php): a list of what waits for a second person, and the
 * approve / reject actions. Each row's kind decides who may approve it.
 *
 *   GET /approvals                        as it always was: the kinds I may decide plus what I asked for (Stalls, Advances)
 *   GET /approvals?box=mine               waiting for a decision I may take (kind permission, not asked by me, my locations)
 *   GET /approvals?box=requested          asked by me, whatever its state
 *   GET /approvals?box=decided            decided by me, or decided on a kind I may decide
 *   GET /approvals/{id}                   one request (the inbox opens it from a link)
 *   POST /approvals/{id}/approve|reject   { note }
 *
 * Every row carries kind_label, a human ref_label (document number / person), requested_by_name, age.
 */
class ApprovalController
{
    private const SORTABLE = ['created' => 'a.created_at', 'amount' => 'a.amount', 'kind' => 'a.kind', 'decided' => '(a.decided_at IS NULL) ASC, a.decided_at'];
    private const STATES = ['pending_approval', 'approved', 'rejected', 'cancelled'];

    /**
     * ref_type => [table, number columns to try in order, name column for a person]. A type not listed is looked up
     * by its own name (a table called like it, with a column ending in _no).
     */
    private const REFS = [
        'purchase_order'  => ['purchase_orders', ['po_no']],
        'requisition'     => ['purchase_requisitions', ['req_no', 'requisition_no', 'pr_no']],
        'stock_count'     => ['stock_counts', ['count_no', 'session_no', 'sc_no']],
        'sales_order'     => ['sales_orders', ['so_no']],
        'expense'         => ['expenses', ['expense_no', 'exp_no', 'voucher_no']],
        'leave_request'   => ['leave_requests', ['leave_no', 'request_no']],
        'salary_advance'  => ['salary_advances', ['advance_no', 'adv_no']],
        'student'         => ['students', ['student_code'], 'name'],
        'stall'           => ['stall_events', ['event_no']],
        'stall_event'     => ['stall_events', ['event_no']],
        'stock_transfer'  => ['stock_transfers', ['transfer_no']],
        'work_order'      => ['work_orders', ['wo_no']],
        'pos_device'      => ['pos_devices', ['device_code'], 'name'],
        'pos_bill'        => ['pos_bills', ['bill_no']],
    ];

    /** @return string[] the kinds this user may decide */
    private function decidableKinds(array $user): array
    {
        return Approvals::decidableKinds($user);
    }

    // GET /approvals?box=&status=&kind=
    public function index(Request $request): void
    {
        $user = $request->user;
        $me = (int)$user['user_id'];
        $box = (string)$request->query('box', '');
        $kind = (string)$request->query('kind', '');
        $mine = $this->decidableKinds($user);

        if ($box === '') {
            // The original behaviour, unchanged for the Stalls and Advances pages.
            $where = ' WHERE 1 = 1';
            $params = [];
            $status = (string)$request->query('status', 'pending_approval');
            if (in_array($status, self::STATES, true)) { $where .= ' AND a.status = ?'; $params[] = $status; }
            if (isset(Approvals::KINDS[$kind])) { $where .= ' AND a.kind = ?'; $params[] = $kind; }
            $where .= ' AND (a.requested_by = ?' . ($mine ? ' OR a.kind IN (' . Database::placeholders($mine) . ')' : '') . ')';
            $params[] = $me;
            array_push($params, ...$mine);
            $where .= Scope::sql($user, 'a.location_id', $params);
            $summary = null;
        } else {
            if (!in_array($box, ['mine', 'requested', 'decided'], true)) throw AppException::validation(['box' => 'Choose mine, requested or decided']);
            [$where, $params] = $this->boxWhere($user, $box, $mine);
            $status = (string)$request->query('status', '');
            if ($box === 'decided' && in_array($status, ['approved', 'rejected', 'cancelled'], true)) { $where .= ' AND a.status = ?'; $params[] = $status; }
            if ($box === 'requested' && in_array($status, self::STATES, true)) { $where .= ' AND a.status = ?'; $params[] = $status; }
            if (isset(Approvals::KINDS[$kind])) { $where .= ' AND a.kind = ?'; $params[] = $kind; }
            $search = trim((string)$request->query('search', ''));
            if ($search !== '') {
                $where .= ' AND (a.request_no LIKE ? OR a.reason LIKE ? OR ru.name LIKE ?)';
                array_push($params, "%$search%", "%$search%", "%$search%");
            }
            $summary = [];
            foreach (['mine', 'requested', 'decided'] as $b) {
                [$w, $p] = $this->boxWhere($user, $b, $mine);
                $summary[$b] = (int)Database::value('SELECT COUNT(*) FROM approval_requests a' . $w, $p);
            }
        }

        [$rows, $pg] = ListQuery::run($request,
            'a.*, ru.name AS requested_by_name, du.name AS decided_by_name, l.name AS location_name',
            'FROM approval_requests a JOIN users ru ON ru.user_id = a.requested_by LEFT JOIN users du ON du.user_id = a.decided_by LEFT JOIN locations l ON l.id = a.location_id' . $where,
            $params, self::SORTABLE, $box === 'decided' ? 'decided' : 'created', 'desc');
        $rows = $this->present($rows, $user);
        Response::paginated($rows, $pg, 200, $summary === null ? [] : ['summary' => ['counts' => $summary]]);
    }

    /**
     * Decisions that are taken on their own screen rather than through approval_requests, so the inbox can point at
     * them: [source, label, permission(s), SQL (id, doc_no, label, at, location_id), link to the list, link to one row].
     */
    private const ELSEWHERE = [
        ['stock_adjustment', 'Stock adjustments to approve', 'stock.approve',
            "SELECT a.id, a.adj_no AS doc_no, CONCAT(l.name, ' · ', a.reason) AS label, a.created_at AS at, a.location_id FROM stock_adjustments a JOIN locations l ON l.id = a.location_id WHERE a.status = 'pending'",
            '/inventory/stock?tab=adjustments', null],
        ['transfer_discrepancy', 'Transfer shortages to resolve', 'stock.approve|stock.adjust',
            "SELECT t.id, t.transfer_no AS doc_no, CONCAT(fl.name, ' → ', tl.name) AS label, COALESCE(t.received_at, t.dispatched_at) AS at, t.to_location_id AS location_id
               FROM stock_transfers t JOIN locations fl ON fl.id = t.from_location_id JOIN locations tl ON tl.id = t.to_location_id WHERE t.status = 'part_received'",
            '/inventory/transfers', '/inventory/transfers?open=%d'],
        ['sales_return', 'Returned goods to restock or write off', 'stock.approve',
            "SELECT r.id, r.return_no AS doc_no, CONCAT(l.name, ' · ', COALESCE(r.reason, '')) AS label, r.created_at AS at, r.location_id FROM sales_returns r JOIN locations l ON l.id = r.location_id WHERE r.status = 'quarantined'",
            '/sales/dispatch?tab=returns', null],
        ['yield_variance', 'Work cards with output above plan', 'production.approve',
            "SELECT w.id, w.wo_no AS doc_no, l.name AS label, w.updated_at AS at, w.unit_location_id AS location_id FROM work_orders w JOIN locations l ON l.id = w.unit_location_id WHERE w.variance_status = 'pending'",
            '/production/work-orders', '/production/work-orders?open=%d'],
        ['pos_shift', 'Counter shifts with a cash difference', 'settlements.approve',
            "SELECT s.id, s.shift_no AS doc_no, CONCAT(l.name, ' · ', s.variance) AS label, s.closed_at AS at, s.location_id FROM pos_shifts s JOIN locations l ON l.id = s.location_id WHERE s.status = 'closed'",
            '/sales/shifts', '/sales/shifts?open=%d'],
        ['day_close', 'Day closes with a cash difference', 'settlements.approve',
            "SELECT s.id, CONCAT('Day ', s.business_date) AS doc_no, CONCAT(l.name, ' · ', s.variance) AS label, s.created_at AS at, s.location_id FROM pos_settlements s JOIN locations l ON l.id = s.location_id WHERE s.status = 'closed'",
            '/accounts/payments?tab=pos', null],
        ['upi_check', 'Counter UPI payments to verify', 'payments.record|settlements.approve',
            "SELECT i.ref_id AS id, b.bill_no AS doc_no, l.name AS label, i.created_at AS at, i.location_id FROM sync_issues i JOIN pos_bills b ON b.id = i.ref_id LEFT JOIN locations l ON l.id = i.location_id
              WHERE i.ref_type = 'pos_bill' AND i.issue_type = 'payment' AND i.status = 'open'",
            '/accounts/payments?tab=pos', null],
    ];

    /**
     * GET /approvals/elsewhere — what else waits for this person's decision on another screen: stock adjustments,
     * transfer shortages, returned goods, output above plan, shift and day-close differences, UPI checks. Each group
     * has a count, the oldest five and a link to where it is decided (the inbox itself decides only approval_requests).
     */
    public function elsewhere(Request $request): void
    {
        $user = $request->user;
        $out = [];
        foreach (self::ELSEWHERE as [$source, $label, $perm, $sql, $listLink, $rowLink]) {
            $can = false;
            foreach (explode('|', $perm) as $p) if (Permission::can($user, $p)) { $can = true; break; }
            if (!$can) continue;
            $params = [];
            $scoped = "SELECT * FROM ($sql) x WHERE 1 = 1" . Scope::sql($user, 'x.location_id', $params);
            $count = (int)Database::value("SELECT COUNT(*) FROM ($scoped) c", $params);
            if ($count === 0) continue;
            $rows = Database::fetchAll("$scoped ORDER BY x.at ASC LIMIT 5", $params);
            $out[] = [
                'source' => $source, 'label' => $label, 'count' => $count, 'link' => $listLink,
                'items' => array_map(fn($r) => ['id' => (int)$r['id'], 'doc_no' => $r['doc_no'], 'label' => $r['label'], 'at' => $r['at'],
                    'link' => $rowLink ? sprintf($rowLink, (int)$r['id']) : $listLink], $rows),
            ];
        }
        Response::success($out);
    }

    // GET /approvals/{id}
    public function show(Request $request): void
    {
        $user = $request->user;
        $row = Database::fetch(
            'SELECT a.*, ru.name AS requested_by_name, du.name AS decided_by_name, l.name AS location_name
               FROM approval_requests a JOIN users ru ON ru.user_id = a.requested_by LEFT JOIN users du ON du.user_id = a.decided_by LEFT JOIN locations l ON l.id = a.location_id
              WHERE a.id = ?', [(int)$request->param('id')]);
        if (!$row) throw AppException::notFound('Approval request');
        $mine = $this->decidableKinds($user);
        $visible = (int)$row['requested_by'] === (int)$user['user_id']
            || (in_array($row['kind'], $mine, true) && Approvals::departmentAllows($user, (int)$row['id']));
        if (!$visible || ($row['location_id'] !== null && !Scope::allows($user, (int)$row['location_id']) && (int)$row['requested_by'] !== (int)$user['user_id'])) {
            throw AppException::notFound('Approval request');
        }
        Response::success($this->present([$row], $user)[0]);
    }

    /** The WHERE of one inbox tab: [sql, params]. An approver with no decidable kind sees nothing in mine / decided. */
    private function boxWhere(array $user, string $box, array $kinds): array
    {
        $me = (int)$user['user_id'];
        $params = [];
        $in = $kinds ? ' IN (' . Database::placeholders($kinds) . ')' : ' IN (NULL)';
        // A request with no location (a company-wide document) is open to everyone with the permission.
        $scope = function () use ($user, &$params): string {
            $ids = Scope::locations($user);
            if ($ids === null) return '';
            if (!$ids) return ' AND a.location_id IS NULL';
            array_push($params, ...$ids);
            return ' AND (a.location_id IS NULL OR a.location_id IN (' . Database::placeholders($ids) . '))';
        };
        if ($box === 'mine') {
            array_push($params, ...$kinds);
            // Non-owners do not see their own requests here; the owner may decide any of their own requests.
            $sql = " WHERE a.status = 'pending_approval' AND a.kind$in";
            if (!Approvals::ownerSelfApproves($user)) {
                $sql .= ' AND a.requested_by <> ?';
                $params[] = $me;
            }
            $sql .= $scope();
            $sql .= Approvals::departmentScopeSql($user, $params);
        } elseif ($box === 'requested') {
            $sql = ' WHERE a.requested_by = ?';
            $params[] = $me;
        } else {
            array_push($params, $me);
            array_push($params, ...$kinds);
            $sql = " WHERE a.status IN ('approved','rejected','cancelled') AND (a.decided_by = ? OR a.kind$in)";
            $sql .= $scope();
        }
        return [$sql, $params];
    }

    /** Decode, label and annotate rows for the screens. */
    private function present(array $rows, array $user): array
    {
        $labels = $this->refLabels($rows);
        $me = (int)$user['user_id'];
        foreach ($rows as &$r) {
            $r['kind_label'] = Approvals::KINDS[$r['kind']][0] ?? $r['kind'];
            $r['can_decide'] = $r['status'] === 'pending_approval' && ((int)$r['requested_by'] !== $me || Approvals::mayApproveOwn((string)$r['kind'], $user))
                && Permission::can($user, Approvals::KINDS[$r['kind']][1] ?? '')
                && ($r['location_id'] === null || Scope::allows($user, (int)$r['location_id']))
                && (!in_array($r['kind'], ['leave', 'salary_advance'], true) || Approvals::departmentAllows($user, (int)$r['id']));
            $r['payload'] = $r['payload'] ? json_decode((string)$r['payload'], true) : null;
            $billNo = $r['ref_type'] === 'pos_device' && is_array($r['payload']) ? ($r['payload']['bill_no'] ?? null) : null;
            $r['ref_label'] = ($billNo !== null && $billNo !== '')
                ? (string)$billNo
                : ($labels[$r['ref_type'] . ':' . $r['ref_id']] ?? (Approvals::KINDS[$r['kind']][0] ?? $r['kind']) . ' #' . $r['ref_id']);
            $r['age_hours'] = max(0, (int)floor((time() - strtotime((string)$r['created_at'])) / 3600));
            $r['asked_by_me'] = (int)$r['requested_by'] === $me;
        }
        unset($r);
        return Cast::rows($rows, ['amount'], ['can_decide', 'asked_by_me'], ['ref_id', 'location_id', 'requested_by', 'decided_by', 'age_hours']);
    }

    /**
     * "ref_type:ref_id" => a human label (PO-00012, an expense voucher, a student's name). Looked up in the owning
     * table when it exists; modules still being built simply fall back to "kind #id".
     */
    private function refLabels(array $rows): array
    {
        $byType = [];
        foreach ($rows as $r) $byType[$r['ref_type']][(int)$r['ref_id']] = true;
        $out = [];
        foreach ($byType as $type => $ids) {
            $spec = self::REFS[$type] ?? [$type, []];
            $table = $spec[0];
            if (!preg_match('/^[a-z_]+$/', $table)) continue;
            try {
                $cols = Database::fetchColumn('SELECT column_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ?', [$table]);
                if (!$cols) { $table .= 's'; $cols = Database::fetchColumn('SELECT column_name FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name = ?', [$table]); }
                if (!$cols) continue;
                $numberCol = null;
                foreach ($spec[1] as $c) if (in_array($c, $cols, true)) { $numberCol = $c; break; }
                if ($numberCol === null) foreach ($cols as $c) if (str_ends_with($c, '_no') && $c !== 'admission_no') { $numberCol = $c; break; }
                $nameCol = isset($spec[2]) && in_array($spec[2], $cols, true) ? $spec[2] : null;
                if ($numberCol === null && $nameCol === null) continue;
                $select = array_values(array_filter([$numberCol, $nameCol]));
                foreach (Database::fetchAll('SELECT id, ' . implode(', ', $select) . " FROM `$table` WHERE id IN (" . Database::placeholders(array_keys($ids)) . ')', array_keys($ids)) as $d) {
                    $out[$type . ':' . $d['id']] = $nameCol ? trim($d[$nameCol] . ($numberCol ? ' (' . $d[$numberCol] . ')' : '')) : (string)$d[$numberCol];
                }
            } catch (Throwable $e) {
                error_log('[Approvals] label lookup failed for ' . $type . ': ' . $e->getMessage());
            }
        }
        return $out;
    }

    // POST /approvals/{id}/approve { note? }
    public function approve(Request $request): void
    {
        $this->decide($request, true);
    }

    // POST /approvals/{id}/reject { note }
    public function reject(Request $request): void
    {
        $this->decide($request, false);
    }

    private function decide(Request $request, bool $approve): void
    {
        $in = new Input($request->body());
        $note = $in->str('note', !$approve, 255, 'Reason');
        $in->done();
        $row = Approvals::decide($request, (int)$request->param('id'), $approve, $note);
        Response::success(['id' => (int)$row['id'], 'status' => $row['status']], $approve ? 'Approved' : 'Rejected');
    }
}
