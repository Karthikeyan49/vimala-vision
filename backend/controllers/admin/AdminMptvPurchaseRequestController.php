<?php
declare(strict_types=1);

/**
 * MP TV — Purchase Request Controller (req.md §6.8)
 *
 * Flow: Purchase Request → Purchased → Inventory → Sales Order → Sales.
 * Deliberately lean: no vendors, no POs, no approvals-with-budgets. Once a PR
 * reaches `purchased`, the physical units are inwarded through the Machines
 * module carrying `purchase_request_id`, which closes the loop into Inventory.
 *
 * Migration 140 makes this the purchase register the client actually keeps —
 * their "PRECIOUS MATERAIL" sheet — so a request now carries the supplier bill
 * number and each line carries the goods, the quantity with its unit, and the
 * money: taxable amount, CGST, SGST. The line total is amount + the taxes and
 * is never stored, the same rule 105 applied to the request total.
 *
 * A line's goods do not have to be in the catalogue already. Type a
 * description nobody has bought before and the item is created as it is saved,
 * because the alternative is telling a store keeper holding a bill to go and
 * add a sales item first, which is how bills end up on paper instead.
 *
 * Class name is prefixed Mptv to avoid colliding with the template's
 * AdminPurchaseRequestController, which is loaded earlier in index.php.
 *
 * GET    /admin/mptv-purchase-requests           — list (status, requested_by, search)
 * GET    /admin/mptv-purchase-requests/{id}      — one PR + items + inwarded machines
 * POST   /admin/mptv-purchase-requests           — create (with items)
 * PUT    /admin/mptv-purchase-requests/{id}      — update header and/or replace items
 * POST   /admin/mptv-purchase-requests/{id}/status — move through the flow
 * DELETE /admin/mptv-purchase-requests/{id}      — delete (draft/rejected only)
 */
class AdminMptvPurchaseRequestController
{
    /**
     * Which status may follow which. Guards against jumping straight to a
     * terminal state, and against reviving a purchased PR.
     *
     * Nothing may be moved out of `partially_received` by hand: goods have
     * physically arrived against it, and the way back is to void the receipt
     * that says so, not to overwrite the status that summarises it.
     */
    private const TRANSITIONS = [
        // What the REQUEST side may do (migration 207). Turning a request into
        // an order, sending it back and cancelling an order are Purchase Orders
        // actions now — confirm() and rejectOrder() — so whoever only raises
        // requests cannot approve their own.
        'draft'              => ['submitted'],
        'submitted'          => ['draft'],
        'approved'           => [],
        'partially_received' => [],
        'rejected'           => ['draft'],
        'purchased'          => [],
    ];

    /** The statuses a record is a REQUEST in; past these it is a purchase order. */
    private const REQUEST_STATUSES = ['draft', 'submitted', 'rejected'];

    /** Which pool a line's goods land in — migration 141. */
    private const ITEM_KINDS = ['stock', 'machine', 'vehicle'];

    /**
     * Sortable columns — a whitelist keyed by what the client sends.
     *
     * `total` repeats the total subquery rather than referencing its alias:
     * MySQL will not sort a paged query by an alias defined in the same select
     * list reliably across versions, and repeating it keeps the sort honest
     * about what it is ordering by.
     *
     * Built rather than declared because what a total IS depends on whether
     * migration 140 has run — see totalSql().
     */
    private static function sortable(): array
    {
        return [
            'request_date' => 'pr.request_date',
            'pr_number'    => 'pr.pr_number',
            'po_number'    => 'pr.po_number',
            'requested_by' => 'e.name',
            'status'       => 'pr.status',
            'total'        => '(SELECT ' . self::totalSql() . '
                                  FROM purchase_request_items i
                                 WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id)',
            'created'      => 'pr.created_at',
        ];
    }

    /**
     * What a request is worth, in SQL.
     *
     * Migration 140 moved the money onto the line as an amount plus its taxes.
     * Before it, the only figure was quantity times a unit price. A build can
     * reach the server before its migration does, and this page is opened every
     * day by somebody holding a delivery, so the older shape stays readable
     * rather than the list dying on an unknown column.
     */
    private static function totalSql(): string
    {
        return self::hasColumn('purchase_request_items', 'amount')
            ? 'COALESCE(SUM(i.amount + i.cgst + i.sgst + i.igst), 0)'
            : 'COALESCE(SUM(i.quantity * i.estimated_unit_price), 0)';
    }

    /** GET /admin/mptv-purchase-requests — the requests (everything raised as one). */
    public function index(Request $request): void
    {
        $this->listPurchases($request, 'request');
    }

    /**
     * GET /admin/mptv-purchase-orders — confirmed orders; `?queue=to_confirm`
     * is the requests waiting for somebody to confirm them instead.
     */
    public function indexOrders(Request $request): void
    {
        $this->listPurchases($request, $request->query('queue') === 'to_confirm' ? 'to_confirm' : 'order');
    }

    private function listPurchases(Request $request, string $scope): void
    {
        $tenantId = Database::tenantId();

        // The PR total is computed, never stored (DB-NORMALIZATION-REPORT Rule A).
        //
        // These three correlated subqueries are exactly why ListQuery takes the
        // select list and the FROM clause separately: the row COUNT runs on the
        // FROM alone, so counting 500 purchase requests does not also run 1500
        // subqueries whose results are then thrown away.
        $columns = "pr.*, e.name AS requested_by_name,
                       (SELECT " . self::totalSql() . "
                          FROM purchase_request_items i
                         WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id) AS estimated_total,
                       (SELECT COUNT(*) FROM purchase_request_items i
                         WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id) AS item_count,
                       -- What was actually asked for. A bare count told the list
                       -- nothing -- a quantity alone is not something anybody
                       -- can approve without opening the request.
                       (SELECT GROUP_CONCAT(CONCAT(p.name, ' x', TRIM(TRAILING '.' FROM TRIM(TRAILING '0' FROM i.quantity)))
                                            ORDER BY i.id SEPARATOR ', ')
                          FROM purchase_request_items i
                          LEFT JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
                         WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id) AS item_summary"
                     . self::vendorNameSelect();

        $sql = "FROM purchase_requests pr
                  LEFT JOIN employees e ON e.id = pr.requested_by AND e.tenant_id = pr.tenant_id"
             . self::vendorJoin()
             . " WHERE pr.tenant_id = ?";
        $params = [$tenantId];

        // Which stage this list is (migration 207). Requests are everything that
        // was RAISED as a request, including the ones since confirmed, so the
        // requester can follow theirs through to its PO number. Orders are
        // everything with a PO number; the to-confirm queue is what is waiting.
        if (self::hasPurchaseFlow()) {
            if ($scope === 'request')    $sql .= " AND pr.origin = 'request'";
            if ($scope === 'order')      $sql .= ' AND pr.po_number IS NOT NULL';
            if ($scope === 'to_confirm') $sql .= " AND pr.status = 'submitted'";
        }

        if ($s = $request->query('status')) {
            if (!in_array($s, Mptv::PR_STATUSES, true)) {
                Response::error('status must be one of: ' . implode(', ', Mptv::PR_STATUSES), 422);
            }
            $sql .= ' AND pr.status = ?';
            $params[] = (string)$s;
        }
        if ($e = $request->query('requested_by')) { $sql .= ' AND pr.requested_by = ?'; $params[] = (int)$e; }
        if (($v = $request->query('vendor_id')) && self::hasColumn('purchase_requests', 'vendor_id')) {
            $sql .= ' AND pr.vendor_id = ?';
            $params[] = (int)$v;
        }
        if ($f = $request->query('from')) { $sql .= ' AND pr.request_date >= ?'; $params[] = (string)$f; }
        if ($t = $request->query('to'))   { $sql .= ' AND pr.request_date <= ?'; $params[] = (string)$t; }
        if ($q = $request->query('search')) {
            $fields = ['pr.pr_number', 'pr.notes', 'e.name'];
            if (self::hasPurchaseFlow()) $fields[] = 'pr.po_number';
            if (self::hasColumn('purchase_requests', 'bill_no')) $fields[] = 'pr.bill_no';
            if (self::hasColumn('purchase_requests', 'internal_bill_number')) $fields[] = 'pr.internal_bill_number';
            $sql .= ' AND (' . implode(' LIKE ? OR ', $fields) . ' LIKE ?)';
            $like = '%' . $q . '%';
            foreach ($fields as $_) $params[] = $like;
        }

        [$rows, $pagination] = ListQuery::run(
            $request,
            $columns,
            $sql,
            $params,
            self::sortable(),
            'id',
            'desc'
        );

        // Whether the viewer raised each one (migration 208). The session cannot
        // say: an admin login with a staff record has no employee id on it, and
        // the confirm screens need to know whose request is whose.
        $me = Mptv::actorEmployeeId($request);
        Response::paginated(array_map(function (array $r) use ($me): array {
            return $this->format($r) + ['raised_by_me' => $me !== null && (int)$r['requested_by'] === $me];
        }, $rows), $pagination);
    }

    public function show(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = $this->fetchHeader($id, $tenantId);
        if (!$row) Response::error('Purchase request not found', 404);

        $data = $this->format($row);
        $me = Mptv::actorEmployeeId($request);
        $data['raised_by_me'] = $me !== null && (int)$row['requested_by'] === $me;
        $data['items']    = $this->items($id, $tenantId);
        $data['receipts'] = $this->receipts($id, $tenantId);
        // Closes the §6.8 loop: which physical units came in against this PR.
        $data['inwarded_machines'] = Database::fetchAll(
            'SELECT id, machine_id, make, serial_no, model, status, created_at
               FROM machines WHERE purchase_request_id = ? AND tenant_id = ?
              ORDER BY id ASC',
            [$id, $tenantId]
        );

        $data['payment_phases'] = $this->phases($id, $tenantId);

        Response::success($data);
    }

    // ── Phase-wise payment plan (migration 165) ─────────────────────────────
    //
    // The PLAN only. Money still lives in mptv_vendor_ledger, and a settled
    // phase points at the ledger row that paid it — see settlePhase().

    /** Whether migration 165 has run. Checked so the page still loads without it. */
    private static function hasPhases(): bool
    {
        static $has = null;
        if ($has === null) {
            try {
                $has = (int)(Database::fetch(
                    "SELECT COUNT(*) AS c FROM information_schema.tables
                      WHERE table_schema = DATABASE() AND table_name = 'mptv_purchase_payment_phases'"
                )['c'] ?? 0) > 0;
            } catch (\Throwable $e) {
                $has = false;
            }
        }
        return $has;
    }

    /**
     * The agreed phases, plus what is actually paid against this purchase.
     *
     * `paid_total` is read from the LEDGER, not from the phases: a payment can
     * be recorded against the vendor without anyone having planned a phase for
     * it, and the plan must not contradict the money.
     */
    private function phases(int $prId, int $tenantId): array
    {
        if (!self::hasPhases()) {
            return ['rows' => [], 'planned_total' => 0.0, 'paid_total' => 0.0, 'payments' => []];
        }
        $rows = Database::fetchAll(
            'SELECT * FROM mptv_purchase_payment_phases
              WHERE purchase_request_id = ? AND tenant_id = ?
              ORDER BY (due_date IS NULL), due_date ASC, seq ASC, id ASC',
            [$prId, $tenantId]
        );
        $out = [];
        foreach ($rows as $r) {
            $out[] = [
                'id'             => (int)$r['id'],
                'seq'            => (int)$r['seq'],
                'label'          => (string)$r['label'],
                'amount'         => (float)$r['amount'],
                'due_date'       => $r['due_date'],
                'payment_method' => (string)$r['payment_method'],
                'notes'          => $r['notes'],
                // A phase is paid only while its ledger row still exists —
                // reversing the payment reopens the phase automatically.
                'paid'           => $r['ledger_entry_id'] !== null,
                'paid_on'        => $r['paid_on'],
            ];
        }
        // Payments recorded against this purchase, whichever way they were made.
        $paid = (float)(Database::fetch(
            "SELECT COALESCE(SUM(-amount), 0) AS p FROM mptv_vendor_ledger
              WHERE purchase_request_id = ? AND tenant_id = ? AND kind = 'payment'",
            [$prId, $tenantId]
        )['p'] ?? 0);

        // The individual payments, newest first — the card lists them so the desk
        // can see how many went out, for how much, and when.
        $rowsPaid = Database::fetchAll(
            "SELECT id, entry_date, -amount AS amount, payment_method, reference, notes
               FROM mptv_vendor_ledger
              WHERE purchase_request_id = ? AND tenant_id = ? AND kind = 'payment'
              ORDER BY entry_date DESC, id DESC",
            [$prId, $tenantId]
        );
        $payments = array_map(static fn ($p) => [
            'id'        => (int)$p['id'],
            'date'      => $p['entry_date'],
            'amount'    => (float)$p['amount'],
            'method'    => (string)($p['payment_method'] ?? ''),
            'reference' => (string)($p['reference'] ?? ''),
            'notes'     => (string)($p['notes'] ?? ''),
        ], $rowsPaid);

        return [
            'rows'          => $out,
            'planned_total' => round(array_sum(array_column($out, 'amount')), 2),
            'paid_total'    => round($paid, 2),
            'payments'      => $payments,
        ];
    }

    /** POST /admin/mptv-purchase-requests/{id}/payment-phases */
    public function addPhase(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        if (!self::hasPhases()) Response::error('Payment phases are not enabled — run migration 165', 503);

        $pr = $this->fetchHeader($id, $tenantId);
        if (!$pr) Response::error('Purchase request not found', 404);

        $label  = trim((string)$request->input('label', ''));
        $amount = round((float)$request->input('amount', 0), 2);
        $due    = trim((string)$request->input('due_date', ''));
        $method = trim((string)$request->input('payment_method', ''));

        if ($label === '')  Response::error('Name this phase, e.g. Advance', 422);
        if ($amount <= 0)   Response::error('A phase amount must be greater than zero', 422);

        // The plan may not promise more than the purchase is worth. Without this
        // three phases could each look reasonable and together exceed the bill,
        // producing a schedule that can never be completed.
        $total   = round((float)($pr['estimated_total'] ?? 0), 2);
        $planned = (float)(Database::fetch(
            'SELECT COALESCE(SUM(amount), 0) AS p FROM mptv_purchase_payment_phases
              WHERE purchase_request_id = ? AND tenant_id = ?',
            [$id, $tenantId]
        )['p'] ?? 0);
        if ($total > 0.005 && ($planned + $amount) - $total > 0.005) {
            Response::error(
                'That exceeds what is left to schedule. Total ' . number_format($total, 2)
                . ', already scheduled ' . number_format($planned, 2)
                . ', left ' . number_format(max(0.0, $total - $planned), 2) . '.',
                422
            );
        }

        $seq = (int)(Database::fetch(
            'SELECT COALESCE(MAX(seq), 0) + 1 AS s FROM mptv_purchase_payment_phases
              WHERE purchase_request_id = ? AND tenant_id = ?',
            [$id, $tenantId]
        )['s'] ?? 1);

        Database::insert('mptv_purchase_payment_phases', [
            'tenant_id'           => $tenantId,
            'purchase_request_id' => $id,
            'seq'                 => $seq,
            'label'               => $label,
            'amount'              => $amount,
            'due_date'            => $due !== '' ? $due : null,
            'payment_method'      => $method,
            'notes'               => trim((string)$request->input('notes', '')) ?: null,
            'created_by'          => (int)($request->user['user_id'] ?? 0) ?: null,
        ]);

        Response::success($this->phases($id, $tenantId), 'Phase added to the schedule');
    }

    /**
     * POST /admin/mptv-purchase-requests/{id}/payment-phases/{phase_id}/settle
     *
     * Writes the real payment to the vendor ledger and links the phase to it, so
     * the vendor balance moves through the one path it always has.
     */
    public function settlePhase(Request $request): void
    {
        $id       = (int)$request->param('id');
        $phaseId  = (int)$request->param('phase_id');
        $tenantId = Database::tenantId();
        if (!self::hasPhases()) Response::error('Payment phases are not enabled — run migration 165', 503);

        $pr = $this->fetchHeader($id, $tenantId);
        if (!$pr) Response::error('Purchase request not found', 404);

        $phase = Database::fetch(
            'SELECT * FROM mptv_purchase_payment_phases
              WHERE id = ? AND purchase_request_id = ? AND tenant_id = ? LIMIT 1',
            [$phaseId, $id, $tenantId]
        );
        if (!$phase) Response::error('Payment phase not found', 404);
        if ($phase['ledger_entry_id'] !== null) Response::error('This phase is already paid', 422);

        $vendorId = (int)($pr['vendor_id'] ?? 0);
        if ($vendorId <= 0) Response::error('This purchase has no vendor, so a payment cannot be recorded against it', 422);

        // What actually moved may differ from what was agreed.
        $amount = $request->input('amount', null);
        $amount = ($amount === null || $amount === '')
            ? (float)$phase['amount']
            : round(max(0.0, (float)$amount), 2);
        if ($amount <= 0) Response::error('Payment amount must be greater than zero', 422);

        $method = trim((string)$request->input('payment_method', (string)$phase['payment_method']));
        if ($method === '') Response::error('How was it paid? Choose a payment method', 422);

        $paidOn = trim((string)$request->input('paid_on', '')) ?: date('Y-m-d');

        Database::beginTransaction();
        try {
            // Negative: a payment REDUCES what MP TV owes (see mptv_vendor_ledger).
            $entryId = VendorLedger::post($tenantId, $vendorId, 'payment', -abs($amount), $paidOn, [
                'payment_method'      => $method,
                'reference'           => trim((string)$request->input('reference', '')),
                'purchase_request_id' => $id,
                'notes'               => (string)$phase['label'],
                'created_by'          => (int)($request->user['user_id'] ?? 0) ?: null,
            ]);
            Database::execute(
                'UPDATE mptv_purchase_payment_phases
                    SET ledger_entry_id = ?, paid_on = ?, amount = ?, payment_method = ?
                  WHERE id = ? AND tenant_id = ?',
                [$entryId, $paidOn, $amount, $method, $phaseId, $tenantId]
            );
            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            throw $e;
        }

        Response::success($this->phases($id, $tenantId), 'Phase marked paid');
    }

    /**
     * POST /admin/mptv-purchase-requests/{id}/pay
     *
     * Record a payment straight against this purchase — no schedule, no phase.
     * The detail card now shows Bill / Paid / Remaining and a single "Record
     * payment" button; this is that button. It writes the same
     * mptv_vendor_ledger payment a settled phase would, linked to the PR, so
     * the vendor balance and every "paid against this order" figure keep moving
     * through the one path they always have — the same path the Vendor page uses
     * when it splits a payment across several orders.
     *
     * Capped at what is still outstanding on the order: its total minus what the
     * ledger already records paid against it (phase-settled or vendor-allocated).
     */
    public function recordPayment(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $pr = $this->fetchHeader($id, $tenantId);
        if (!$pr) Response::error('Purchase request not found', 404);

        $vendorId = (int)($pr['vendor_id'] ?? 0);
        if ($vendorId <= 0) Response::error('This purchase has no vendor, so a payment cannot be recorded against it', 422);

        $amount = round(max(0.0, (float)$request->input('amount', 0)), 2);
        if ($amount <= 0) Response::error('Payment amount must be greater than zero', 422);

        $method = trim((string)$request->input('payment_method', ''));
        if ($method === '') Response::error('How was it paid? Choose a payment method', 422);

        $paidOn = trim((string)$request->input('paid_on', '')) ?: date('Y-m-d');

        $total = round((float)($pr['estimated_total'] ?? 0), 2);
        $paid  = (float)(Database::fetch(
            "SELECT COALESCE(SUM(-amount), 0) AS p FROM mptv_vendor_ledger
              WHERE purchase_request_id = ? AND tenant_id = ? AND kind = 'payment'",
            [$id, $tenantId]
        )['p'] ?? 0);
        $outstanding = round($total - $paid, 2);
        if ($outstanding <= 0.005) Response::error('This purchase is already fully paid', 422);
        if ($amount - $outstanding > 0.005) {
            Response::error('That is more than the ' . number_format($outstanding, 2)
                . ' still outstanding on this purchase', 422);
        }

        VendorLedger::post($tenantId, $vendorId, 'payment', -abs($amount), $paidOn, [
            'payment_method'      => $method,
            'reference'           => trim((string)$request->input('reference', '')),
            'purchase_request_id' => $id,
            'notes'               => 'Payment against ' . ($pr['pr_number'] ?? ('purchase #' . $id)),
            'created_by'          => (int)($request->user['user_id'] ?? 0) ?: null,
        ]);

        Response::success($this->phases($id, $tenantId), 'Payment recorded');
    }

    /** DELETE /admin/mptv-purchase-requests/{id}/payment-phases/{phase_id} */
    public function deletePhase(Request $request): void
    {
        $id       = (int)$request->param('id');
        $phaseId  = (int)$request->param('phase_id');
        $tenantId = Database::tenantId();
        if (!self::hasPhases()) Response::error('Payment phases are not enabled — run migration 165', 503);

        $phase = Database::fetch(
            'SELECT * FROM mptv_purchase_payment_phases
              WHERE id = ? AND purchase_request_id = ? AND tenant_id = ? LIMIT 1',
            [$phaseId, $id, $tenantId]
        );
        if (!$phase) Response::error('Payment phase not found', 404);
        // Removing a plan must never quietly remove money. The ledger entry is
        // reversed on the vendor's page, where reversals belong.
        if ($phase['ledger_entry_id'] !== null) {
            Response::error('This phase has been paid. Reverse the payment on the vendor first.', 422);
        }

        Database::execute(
            'DELETE FROM mptv_purchase_payment_phases WHERE id = ? AND tenant_id = ?',
            [$phaseId, $tenantId]
        );
        Response::success($this->phases($id, $tenantId), 'Phase removed from the schedule');
    }

    /** POST /admin/mptv-purchase-requests — raise a request. */
    public function store(Request $request): void
    {
        $this->create($request, false);
    }

    /**
     * POST /admin/mptv-purchase-orders — a purchaser placing an order directly,
     * without a request in front of it. Born confirmed, with its PO number.
     */
    public function storeOrder(Request $request): void
    {
        $this->create($request, true);
    }

    private function create(Request $request, bool $asOrder): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        /*
         * Who raised it is no longer asked for on the form.
         *
         * It was a dropdown of every employee that the person filling the form
         * set to themselves, which is a question with one honest answer that the
         * screen already knew. It is taken from the session now. A body value is
         * still accepted so an API caller (and the edit form) can set it
         * deliberately, and 0 stands for "the owner account", which is a `users`
         * row with no `employees` row behind it — the joins are all LEFT JOINs,
         * so that reads back as no name rather than as a broken row.
         */
        $requestedBy = Mptv::actorEmployeeId($request) ?? 0;
        if (array_key_exists('requested_by', $body) && $body['requested_by'] !== null && $body['requested_by'] !== '') {
            if (filter_var($body['requested_by'], FILTER_VALIDATE_INT) === false || (int)$body['requested_by'] <= 0) {
                Response::error('Requested By must be a positive integer', 422);
            }
            $requestedBy = (int)$body['requested_by'];
            $employee = Database::fetch('SELECT id FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1', [$requestedBy, $tenantId]);
            if (!$employee) Response::error('Employee not found', 404);
        }

        $requestDate = trim((string)($body['request_date'] ?? '')) ?: date('Y-m-d');
        $this->validateDate($requestDate, 'Request date');

        // The supplier's bill number is NOT taken here any more (migration 207):
        // nobody has a bill when an order is placed. It is recorded on the goods
        // receipt when the vendor delivers, or on the order once it arrives.
        $vendor   = $this->validatedVendor($body);
        $vendorId = $this->validatedVendorId($body, $tenantId);
        $neededBy = $this->validatedNeededBy($body);

        // A vendor is required on an ORDER. A payment posts to the vendor ledger,
        // so an order with nobody to pay can never be settled. A REQUEST may name
        // a vendor or leave it to whoever confirms it — that person decides.
        if ($asOrder && self::hasColumn('purchase_requests', 'vendor_id') && $vendorId === null) {
            Response::error('Choose a vendor for this purchase', 422);
        }

        $items = $this->validateItems($body['items'] ?? [], $tenantId, (int)$vendorId);
        if (empty($items)) Response::error('At least one item is required', 422);
        if ($asOrder) $this->assertLinesPriced($items);

        $status = $asOrder
            ? 'approved'
            : (in_array($body['status'] ?? '', ['draft', 'submitted'], true) ? (string)$body['status'] : 'draft');
        $hasFlow = self::hasPurchaseFlow();
        if ($asOrder && !$hasFlow) {
            Response::error('Purchase orders need migration 207 on this server', 503);
        }

        Database::beginTransaction();
        try {
            $header = [
                'tenant_id'    => $tenantId,
                'requested_by' => $requestedBy,
                'request_date' => $requestDate,
                'status'       => $status,
                'notes'        => trim((string)($body['notes'] ?? '')),
            ];
            if (self::hasColumn('purchase_requests', 'bill_no')) $header['bill_no'] = '';
            if (self::hasColumn('purchase_requests', 'vendor'))  $header['vendor']  = $vendor;
            if ($hasFlow) {
                $header['origin']    = $asOrder ? 'order' : 'request';
                $header['needed_by'] = $neededBy;
                if ($asOrder) {
                    $header['po_number']    = Mptv::nextCode('purchase_requests', 'po_number', 'PO', $tenantId);
                    $header['confirmed_by'] = Mptv::actorEmployeeId($request);
                    $header['confirmed_at'] = date('Y-m-d H:i:s');
                    $header['terms']        = $this->validatedTerms($body);
                }
            }
            // The name is still written alongside the id: it is the supplier as
            // printed on that bill, and a vendor later renamed must not silently
            // rewrite the history of what an old bill said.
            if ($vendorId !== null && self::hasColumn('purchase_requests', 'vendor_id')) {
                $header['vendor_id'] = $vendorId;
                if (self::hasColumn('purchase_requests', 'vendor') && $vendor === null) {
                    $name = Database::fetch('SELECT name FROM mptv_vendors WHERE id = ? LIMIT 1', [$vendorId]);
                    if ($name) $header['vendor'] = $name['name'];
                }
            }

            [$id, $prCode] = Mptv::insertWithCode('purchase_requests', 'pr_number', 'PR', $tenantId, $header);
            if (self::hasColumn('purchase_requests', 'internal_bill_number')) {
                Database::update('purchase_requests', [
                    'internal_bill_number' => $this->internalBillNumber($prCode),
                ], ['id' => $id, 'tenant_id' => $tenantId]);
            }

            // Inside the transaction: a line naming goods nobody has bought
            // before creates the item, and a failure further down must take
            // that item away again with it.
            $resolved = $this->resolveItems($items, $tenantId, $id);
            $this->replaceItems($id, $tenantId, $resolved);
            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            error_log('[PurchaseRequest] store failed: ' . $e->getMessage());
            Response::error('Failed to create the purchase request', 500);
        }

        $this->syncVendorLedger($id, $tenantId, $request);

        $data = $this->format($this->fetchHeader($id, $tenantId));
        $data['items'] = $this->items($id, $tenantId);
        Response::success(
            $data,
            $asOrder ? 'Purchase order ' . ($data['po_number'] ?? '') . ' created' : 'Purchase request created',
            201
        );
    }

    /** PUT /admin/mptv-purchase-requests/{id} — edit a REQUEST (draft, submitted or sent back). */
    public function update(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $pr = Database::fetch('SELECT * FROM purchase_requests WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$pr) Response::error('Purchase request not found', 404);

        // Once confirmed it is somebody else's order: the requester's grant must
        // not be a back door into a confirmed order's vendor and prices.
        if (self::hasPurchaseFlow() && !in_array((string)$pr['status'], self::REQUEST_STATUSES, true)) {
            Response::error(
                'This request is now purchase order ' . ($pr['po_number'] ?: $pr['pr_number'])
                . ' — it is edited under Purchase Orders.',
                409
            );
        }

        $this->applyEdits($pr, $request, false);

        $data = $this->format($this->fetchHeader($id, $tenantId));
        $data['items'] = $this->items($id, $tenantId);
        Response::success($data, 'Purchase request updated');
    }

    /** PUT /admin/mptv-purchase-orders/{id} — edit a confirmed ORDER. */
    public function updateOrder(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $pr = Database::fetch('SELECT * FROM purchase_requests WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$pr) Response::error('Purchase order not found', 404);

        // A purchased PR is the record of what was actually bought — frozen.
        if ($pr['status'] === 'purchased') {
            Response::error('This purchase order has been fully received and can no longer be edited.', 409);
        }
        if (in_array((string)$pr['status'], self::REQUEST_STATUSES, true)) {
            Response::error('This is still a purchase request — confirm it as an order first.', 409);
        }
        // Maker-checker, after confirmation too: whoever raised the request
        // could otherwise edit the order back to what they asked for, quietly
        // undoing the confirmer's changes. An order placed directly has no
        // checker step, so its creator may still correct it.
        $actor = Mptv::actorEmployeeId($request);
        if (($pr['origin'] ?? 'request') === 'request' && $actor !== null && (int)($pr['requested_by'] ?? 0) === $actor) {
            Response::error(
                'You raised ' . $pr['pr_number'] . ', so changes to its order are made by somebody else.',
                403
            );
        }

        $this->applyEdits($pr, $request, true);

        $data = $this->format($this->fetchHeader($id, $tenantId));
        $data['items'] = $this->items($id, $tenantId);
        Response::success($data, 'Purchase order updated');
    }

    /**
     * The edits both stages share. `$asOrder` is what an order adds: a vendor
     * and a price on every line are compulsory, and the supplier's bill number
     * and the order's own terms may be set. Writes and re-syncs the vendor
     * ledger; the caller reads the result back.
     */
    private function applyEdits(array $pr, Request $request, bool $asOrder): void
    {
        $id       = (int)$pr['id'];
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $updates = [];
        if (isset($body['requested_by'])) {
            if (filter_var($body['requested_by'], FILTER_VALIDATE_INT) === false || (int)$body['requested_by'] <= 0) {
                Response::error('Requested By must be a positive integer', 422);
            }
            $requestedBy = (int)$body['requested_by'];
            if (!Database::fetch('SELECT id FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1', [$requestedBy, $tenantId])) {
                Response::error('Employee not found', 404);
            }
            $updates['requested_by'] = $requestedBy;
        }
        if (isset($body['request_date'])) {
            $date = trim((string)$body['request_date']);
            if ($date === '') Response::error('Request date cannot be empty', 422);
            $this->validateDate($date, 'Request date');
            $updates['request_date'] = $date;
        }
        if (array_key_exists('notes', $body)) $updates['notes'] = trim((string)$body['notes']);
        // The supplier's bill number arrives with the goods, so only an ORDER
        // carries one — a request has nothing to quote yet.
        if ($asOrder && array_key_exists('bill_no', $body) && self::hasColumn('purchase_requests', 'bill_no')) {
            $updates['bill_no'] = $this->validatedBillNo($body);
        }
        if (self::hasPurchaseFlow()) {
            if (array_key_exists('needed_by', $body)) $updates['needed_by'] = $this->validatedNeededBy($body);
            if ($asOrder && array_key_exists('terms', $body)) $updates['terms'] = $this->validatedTerms($body);
        }
        if (array_key_exists('vendor', $body) && self::hasColumn('purchase_requests', 'vendor')) {
            $updates['vendor'] = $this->validatedVendor($body);
        }
        if (array_key_exists('vendor_id', $body) && self::hasColumn('purchase_requests', 'vendor_id')) {
            $vendorId = $this->validatedVendorId($body, $tenantId);
            $updates['vendor_id'] = $vendorId;
            // Re-stamp the printed name to match, unless this same request set
            // one explicitly — otherwise the row would name one supplier and
            // point at another.
            if ($vendorId !== null && !array_key_exists('vendor', $body) && self::hasColumn('purchase_requests', 'vendor')) {
                $name = Database::fetch('SELECT name FROM mptv_vendors WHERE id = ? LIMIT 1', [$vendorId]);
                if ($name) $updates['vendor'] = $name['name'];
            }
        }

        // An ORDER keeps its vendor — clearing it, or saving a legacy purchase
        // that never had one without adding one, is refused. This is how an old
        // vendor-less purchase gets a payable it can actually settle. A request
        // may still be waiting for whoever confirms it to choose one.
        if (($asOrder || !self::hasPurchaseFlow()) && self::hasColumn('purchase_requests', 'vendor_id')) {
            $effectiveVendor = array_key_exists('vendor_id', $updates)
                ? $updates['vendor_id']
                : ($pr['vendor_id'] ?? null);
            if ($effectiveVendor === null || (int)$effectiveVendor <= 0) {
                Response::error('Choose a vendor for this purchase', 422);
            }
        }

        // Items are replaced wholesale — the form edits the whole line set.
        $newItems = null;
        if (array_key_exists('items', $body)) {
            $newItems = $this->validateItems($body['items'], $tenantId, (int)($updates['vendor_id'] ?? $pr['vendor_id'] ?? 0));
            if (empty($newItems)) Response::error('At least one item is required', 422);
            if ($asOrder) $this->assertLinesPriced($newItems);
        }

        Database::beginTransaction();
        try {
            if (!empty($updates)) {
                Database::update('purchase_requests', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
            }
            if ($newItems !== null) {
                $resolved = $this->resolveItems($newItems, $tenantId, $id);
                $this->replaceItems($id, $tenantId, $resolved);
                // A line that was taken off the request takes its unit with it.
                $this->pruneOrphanUnits($id, $tenantId, $resolved);
            }
            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            error_log('[PurchaseRequest] update failed: ' . $e->getMessage());
            Response::error('Failed to update the purchase request', 500);
        }

        // Re-costed lines, or a different supplier, change what is owed.
        $this->syncVendorLedger($id, $tenantId, $request);
    }

    /** req.md §6.8 — moves the PR along the flow, one legal step at a time. */
    public function updateStatus(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $pr = Database::fetch('SELECT * FROM purchase_requests WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$pr) Response::error('Purchase request not found', 404);

        $newStatus = (string)($body['status'] ?? '');
        if (!in_array($newStatus, Mptv::PR_STATUSES, true)) {
            Response::error('Status must be one of: ' . implode(', ', Mptv::PR_STATUSES), 422);
        }

        $current = (string)$pr['status'];
        if ($newStatus === $current) {
            Response::success($this->format($this->fetchHeader($id, $tenantId)), 'No change');
        }

        // Migration 207 — deciding on a request belongs to Purchase Orders.
        if ($newStatus === 'approved') {
            Response::error('A request becomes an order when it is confirmed under Purchase Orders.', 409);
        }
        if ($newStatus === 'rejected') {
            Response::error('A request is sent back, or an order cancelled, under Purchase Orders.', 409);
        }

        $allowed = self::TRANSITIONS[$current] ?? [];
        if (!in_array($newStatus, $allowed, true)) {
            Response::error(
                'A "' . $current . '" purchase request cannot move to "' . $newStatus . '". '
                . ($allowed ? 'Allowed next: ' . implode(', ', $allowed) . '.' : 'This request is final.'),
                409
            );
        }

        // §6.8 — "purchased" used to be a status flip and nothing else, so the
        // goods never actually arrived anywhere. It is reached only through
        // receive() now, which is what creates the machines and moves the stock.
        if ($newStatus === 'purchased') {
            Response::error(
                'Use Receive stock to mark this purchased — that is what creates the units in Inventory.',
                409
            );
        }

        if ($newStatus === 'submitted') {
            $itemCount = Database::count(
                'SELECT COUNT(*) AS cnt FROM purchase_request_items WHERE purchase_request_id = ? AND tenant_id = ?',
                [$id, $tenantId]
            );
            if ($itemCount === 0) Response::error('Cannot submit a purchase request with no items', 422);
        }

        Database::update('purchase_requests', ['status' => $newStatus], ['id' => $id, 'tenant_id' => $tenantId]);

        // Approval is what turns a request into a payable, and a rejection is
        // what takes it back off the vendor's account.
        $this->syncVendorLedger($id, $tenantId, $request);

        $data = $this->format($this->fetchHeader($id, $tenantId));
        $data['items'] = $this->items($id, $tenantId);

        // CASCADE C14 — once purchased, the units are ready to be inwarded.
        $message = $newStatus === 'purchased'
            ? 'Marked purchased — inward the units in Inventory → Machines, quoting this PR.'
            : 'Purchase request ' . $newStatus;

        Response::success($data, $message);
    }

    // ── Purchase Orders (migration 207) ─────────────────────────────────────

    /**
     * POST /admin/mptv-purchase-orders/{id}/confirm
     *
     * Somebody with the Purchase Orders grant turns a submitted request into an
     * order. The body may carry the same edits an order accepts (vendor, lines,
     * rates, terms, notes) — reviewing a request almost always means fixing
     * something on it — and they are saved before it is confirmed, so the order
     * is exactly what was on the screen when Confirm was pressed.
     */
    public function confirm(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        if (!self::hasPurchaseFlow()) Response::error('Purchase orders need migration 207 on this server', 503);

        $pr = Database::fetch('SELECT * FROM purchase_requests WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$pr) Response::error('Purchase request not found', 404);
        if ((string)$pr['status'] !== 'submitted') {
            Response::error(
                'Only a submitted request can be confirmed as an order. ' . $pr['pr_number'] . ' is "'
                . str_replace('_', ' ', (string)$pr['status']) . '".',
                409
            );
        }

        // Everything checked BEFORE anything is written, so a confirm that is
        // refused leaves the request exactly as it was. applyEdits() enforces the
        // vendor and the price on any lines being sent; lines NOT being sent must
        // already be priced.
        // Maker-checker: the person who asked for the goods is not the person
        // who agrees to buy them. Somebody who needs to order something
        // themselves places a purchase order directly instead.
        $actor = Mptv::actorEmployeeId($request);
        if ($actor !== null && (int)($pr['requested_by'] ?? 0) === $actor) {
            Response::error(
                'You raised ' . $pr['pr_number'] . ' yourself, so somebody else has to confirm it. '
                . 'To order something yourself, create a purchase order directly.',
                403
            );
        }

        $body = $request->body();
        $note = trim((string)($body['review_note'] ?? ''));
        if (mb_strlen($note) > 500) Response::error('The note cannot be longer than 500 characters', 422);
        if (!array_key_exists('items', $body)) $this->assertSavedLinesPriced($id, $tenantId);

        $before = $this->reviewSnapshot($id, $tenantId);
        $this->applyEdits($pr, $request, true);
        $this->assertOrderReady($id, $tenantId);
        $changes = self::describeChanges($before, $this->reviewSnapshot($id, $tenantId));

        $poNumber = $pr['po_number'] ?: Mptv::nextCode('purchase_requests', 'po_number', 'PO', $tenantId);
        Database::update('purchase_requests', [
            'status'       => 'approved',
            'po_number'    => $poNumber,
            'confirmed_by' => Mptv::actorEmployeeId($request),
            'confirmed_at' => date('Y-m-d H:i:s'),
            'review_note'  => $note !== '' ? $note : null,
        ] + (self::hasColumn('purchase_requests', 'confirm_changes')
                // What the confirmer changed from what was asked for, so the
                // requester can see it (migration 208). NULL = taken as asked.
                ? ['confirm_changes' => $changes ? json_encode($changes, JSON_UNESCAPED_UNICODE) : null]
                : []), ['id' => $id, 'tenant_id' => $tenantId]);

        // A confirmed order is a payable.
        $this->syncVendorLedger($id, $tenantId, $request);

        $data = $this->format($this->fetchHeader($id, $tenantId));
        $data['items'] = $this->items($id, $tenantId);
        Response::success($data, $pr['pr_number'] . ' confirmed as purchase order ' . $poNumber);
    }

    /**
     * POST /admin/mptv-purchase-orders/{id}/reject  { reason }
     *
     * Two things one button means, by stage: a SUBMITTED request is sent back to
     * its requester with the reason (they can edit and resubmit); a CONFIRMED
     * order is cancelled — only while nothing has arrived and nothing is paid,
     * because after that the way back is a void or a refund, not a cancel.
     */
    public function rejectOrder(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $pr = Database::fetch('SELECT * FROM purchase_requests WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$pr) Response::error('Purchase request not found', 404);

        $reason = trim((string)($request->body()['reason'] ?? ''));
        if ($reason === '') Response::error('Say why it is being sent back', 422);
        if (mb_strlen($reason) > 500) Response::error('The reason cannot be longer than 500 characters', 422);

        $status = (string)$pr['status'];
        if ($status === 'approved') {
            $received = AdminMptvGoodsReceiptController::tableExists()
                ? (int)(Database::fetch(
                    "SELECT COUNT(*) AS c FROM mptv_goods_receipts
                      WHERE purchase_request_id = ? AND tenant_id = ? AND status <> 'void'",
                    [$id, $tenantId]
                )['c'] ?? 0)
                : 0;
            $paid = (int)(Database::fetch(
                "SELECT COUNT(*) AS c FROM mptv_vendor_ledger
                  WHERE purchase_request_id = ? AND tenant_id = ? AND kind = 'payment'",
                [$id, $tenantId]
            )['c'] ?? 0);
            if ($received > 0) Response::error('Goods have been received against this order — void the receipt first.', 409);
            if ($paid > 0)     Response::error('A payment has been recorded against this order — reverse it first.', 409);
        } elseif ($status !== 'submitted') {
            Response::error('A "' . str_replace('_', ' ', $status) . '" purchase cannot be sent back.', 409);
        }

        $updates = ['status' => 'rejected'];
        if (self::hasPurchaseFlow()) $updates['review_note'] = $reason;
        Database::update('purchase_requests', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        // A cancelled order is no longer owed.
        $this->syncVendorLedger($id, $tenantId, $request);

        $data = $this->format($this->fetchHeader($id, $tenantId));
        $data['items'] = $this->items($id, $tenantId);
        Response::success($data, $status === 'approved' ? 'Purchase order cancelled' : 'Request sent back to the requester');
    }

    /**
     * POST /admin/mptv-purchase-orders/{id}/send — the order has gone to the
     * vendor. Records when and by whom; pressing it again re-stamps it (the
     * order was re-sent). The PDF itself is built in the browser.
     */
    public function markSent(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        if (!self::hasPurchaseFlow()) Response::error('Purchase orders need migration 207 on this server', 503);

        $pr = Database::fetch('SELECT id, status FROM purchase_requests WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$pr) Response::error('Purchase order not found', 404);
        if (!in_array((string)$pr['status'], ['approved', 'partially_received'], true)) {
            Response::error('Only a confirmed order still waiting for goods can be sent to the vendor', 409);
        }
        Database::update('purchase_requests', [
            'sent_at' => date('Y-m-d H:i:s'),
            'sent_by' => Mptv::actorEmployeeId($request),
        ], ['id' => $id, 'tenant_id' => $tenantId]);

        $data = $this->format($this->fetchHeader($id, $tenantId));
        $data['items'] = $this->items($id, $tenantId);
        Response::success($data, 'Marked as sent to the vendor');
    }

    public function destroy(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $pr = Database::fetch('SELECT id, status FROM purchase_requests WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$pr) Response::error('Purchase request not found', 404);

        if (!in_array($pr['status'], ['draft', 'rejected'], true)) {
            Response::error('Only a draft or rejected purchase request can be deleted. This one is "' . $pr['status'] . '".', 409);
        }

        // Units still `on_order` were created BY this request and have never
        // physically existed, so they go with it. Anything that has arrived is
        // inventory now and stops the delete — migration 142.
        $inwarded = Database::count(
            "SELECT COUNT(*) AS cnt FROM machines
              WHERE purchase_request_id = ? AND tenant_id = ? AND status <> 'on_order'",
            [$id, $tenantId]
        );
        if ($inwarded > 0) {
            Response::error('Cannot delete — ' . $inwarded . ' asset(s) were inwarded against this request.', 409);
        }

        Database::beginTransaction();
        try {
            Database::execute(
                "DELETE FROM machines WHERE purchase_request_id = ? AND tenant_id = ? AND status = 'on_order'",
                [$id, $tenantId]
            );
            Database::execute(
                "DELETE FROM vehicles WHERE purchase_request_id = ? AND tenant_id = ? AND status = 'on_order'",
                [$id, $tenantId]
            );
            Database::execute('DELETE FROM purchase_request_items WHERE purchase_request_id = ? AND tenant_id = ?', [$id, $tenantId]);
            Database::execute('DELETE FROM purchase_requests WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
            Database::commit();
        } catch (\Throwable $e) {
            Database::rollBack();
            error_log('[PurchaseRequest] delete failed: ' . $e->getMessage());
            Response::error('Failed to delete the purchase request', 500);
        }

        Response::success(null, 'Purchase request deleted');
    }

    // ── internals ────────────────────────────────────────────────────────────

    /**
     * Is this bill inter-state — IGST — or intra-state — CGST + SGST?
     *
     * Derived from the state codes, never typed. The first two digits of a
     * GSTIN are the state, so the vendor's GSTIN against ours answers it.
     * Migration 160 settled the rule and the reasoning: guessing which pair of
     * taxes a tax document shows is not an option.
     *
     * Falls back to intra-state when either GSTIN is missing — an unregistered
     * local supplier is the ordinary case, and CGST + SGST is what MP TV's own
     * purchases have always carried.
     */
    private static function isInterState(int $vendorId, int $tenantId): bool
    {
        if ($vendorId <= 0) return false;

        $vendor = Database::fetch(
            'SELECT gstin FROM mptv_vendors WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$vendorId, $tenantId]
        );
        $theirs = substr(strtoupper(trim((string)($vendor['gstin'] ?? ''))), 0, 2);
        if ($theirs === '' || !ctype_digit($theirs)) return false;

        // Our own GSTIN wins when it is filled in; the setting is the fallback
        // for a company that has not entered one yet.
        $all = Database::fetchAll(
            "SELECT setting_key, setting_value FROM settings
              WHERE tenant_id = ? AND setting_key IN ('gstin', 'mptv_place_of_supply')",
            [$tenantId]
        );
        $map = array_column($all, 'setting_value', 'setting_key');
        $ours = substr(strtoupper(trim((string)($map['gstin'] ?? ''))), 0, 2);
        if ($ours === '' || !ctype_digit($ours)) {
            $ours = substr(trim((string)($map['mptv_place_of_supply'] ?? '33')), 0, 2);
        }

        return $ours !== '' && $theirs !== $ours;
    }

    /** Validates the incoming line set and resolves every product. */
    /**
     * One line of the bill.
     *
     * Goods are identified EITHER by `product_id`, when the line was picked out
     * of the catalogue, OR by `product_name`, when somebody typed a description
     * that is not in it yet. Nothing is created here - this runs before the
     * transaction opens - so a name is carried through and resolved by
     * resolveItems() once there is something to roll back with.
     */
    private function validateItems(mixed $raw, int $tenantId, int $vendorId = 0): array
    {
        // Decided once for the whole bill, not per line: a supplier is either in
        // our state or not, and one bill cannot be half CGST+SGST and half IGST.
        $interState = self::isInterState($vendorId, $tenantId);

        if (!is_array($raw)) Response::error('Items must be a list', 422);
        if (count($raw) > 500) Response::error('A purchase request cannot contain more than 500 items', 422);

        $items = [];
        foreach ($raw as $index => $item) {
            $label = 'Item ' . ($index + 1);
            if (!is_array($item)) Response::error($label . ' is not valid', 422);

            // An id of 0 or "" is not a product, it is an empty box on the form,
            // and the typed description is then the only thing identifying the
            // goods. Treated as absent rather than as an invalid id.
            $productInput = $item['product_id'] ?? null;
            $productId    = 0;
            if ($productInput !== null && $productInput !== '' && (int)$productInput !== 0) {
                if (filter_var($productInput, FILTER_VALIDATE_INT) === false || (int)$productInput <= 0) {
                    Response::error($label . ': product must be a positive integer', 422);
                }
                $productId = (int)$productInput;
            }

            $productName = trim((string)($item['product_name'] ?? ''));

            // Migration 141 — which pool the goods belong to. Stock is the
            // default because every line written before today was stock.
            $kind = strtolower(trim((string)($item['item_kind'] ?? 'stock')));
            if (!in_array($kind, self::ITEM_KINDS, true)) {
                Response::error($label . ': kind must be one of ' . implode(', ', self::ITEM_KINDS), 422);
            }

            $machineId = (int)($item['machine_id'] ?? 0);
            $vehicleId = (int)($item['vehicle_id'] ?? 0);
            $unit      = null;
            // The record this line points at, if any — 0 for stock and for a new
            // asset/vehicle being created here. Kept in scope for the expansion.
            $existingId = 0;

            if ($kind === 'stock') {
                if ($productId === 0 && $productName === '') {
                    Response::error($label . ': enter a description of goods', 422);
                }
                if (mb_strlen($productName) > 150) {
                    Response::error($label . ': the description of goods cannot be longer than 150 characters', 422);
                }
                if ($productId > 0
                    && !Database::fetch('SELECT id FROM products WHERE id = ? AND tenant_id = ? LIMIT 1', [$productId, $tenantId])) {
                    Response::error($label . ': product not found', 404);
                }
            } else {
                // A machine and a vehicle are each one identified unit, so the
                // line either points at a record that already exists (editing)
                // or carries the details to create one (adding it here).
                $productId   = 0;
                $productName = '';
                $existingId  = $kind === 'machine' ? $machineId : $vehicleId;
                if ($existingId > 0) {
                    $table = $kind === 'machine' ? 'machines' : 'vehicles';
                    if (!Database::fetch("SELECT id FROM {$table} WHERE id = ? AND tenant_id = ? LIMIT 1", [$existingId, $tenantId])) {
                        Response::error($label . ': that ' . $kind . ' no longer exists', 404);
                    }
                } else {
                    $unit = $kind === 'machine'
                        ? $this->validatedMachine($item[$kind] ?? $item, $label, $tenantId)
                        : $this->validatedVehicle($item[$kind] ?? $item, $label, $tenantId);
                }
            }

            $quantityInput = $item['quantity'] ?? null;
            if (!is_numeric($quantityInput)) Response::error($label . ': quantity must be numeric', 422);
            $quantity = (float)$quantityInput;
            if (!is_finite($quantity)) Response::error($label . ': quantity must be finite', 422);
            if ($quantity <= 0)  Response::error($label . ': quantity must be greater than 0', 422);
            if ($quantity > 99_999_999_999.999) Response::error($label . ': quantity exceeds the supported limit', 422);

            // Assets and vehicles are serialised — one physical unit per record.
            // A single line may still buy SEVERAL of the same thing: the bill
            // says "3 UPS", so the line takes a whole-number quantity like any
            // other and is expanded below into one record per unit. Each gets its
            // own code now and its own serial (or registration) when the goods
            // are received. A line pointing at a record that already exists buys
            // more of the same the same way — that record is the first unit and
            // the rest are copies of it. What is not allowed is a fraction of one.
            if ($kind !== 'stock' && (float)(int)$quantity !== $quantity) {
                Response::error($label . ': a ' . $kind . ' is counted in whole units', 422);
            }

            // A vehicle is one registered unit — its own plate, its own VEH code
            // — so a bill for two vans is two lines, each received and registered
            // on its own. An asset is fungible (five identical UPS): its line
            // takes a quantity and the units are serialised one by one at
            // receiving. This is why an asset line is never split on save and a
            // vehicle line is never more than one.
            if ($kind === 'vehicle' && $quantity > 1.0) {
                Response::error($label . ': a vehicle is a single unit — add a line for each', 422);
            }

            $uom = trim((string)($item['uom'] ?? ''));
            if (mb_strlen($uom) > 20) Response::error($label . ': the unit cannot be longer than 20 characters', 422);

            // Rate is the price of ONE unit; amount is rate x quantity, and the
            // client sends both so the arithmetic it displayed is the arithmetic
            // that gets stored. Amount is still authoritative — a bill that
            // rounds its own line total differently from rate x qty is copied
            // out as the bill says, not as we would have computed it.
            $money = [];
            foreach (['amount' => 'amount', 'rate' => 'rate'] as $field => $name) {
                $given = $item[$field] ?? 0;
                if ($given === '' || $given === null) $given = 0;
                if (!is_numeric($given)) Response::error($label . ': ' . $name . ' must be numeric', 422);
                $value = (float)$given;
                if (!is_finite($value)) Response::error($label . ': ' . $name . ' must be finite', 422);
                if ($value < 0) Response::error($label . ': ' . $name . ' cannot be negative', 422);
                if ($value > 9_999_999_999.99) Response::error($label . ': ' . $name . ' exceeds the supported limit', 422);
                $money[$field] = round($value, 2);
            }

            // ONE rate for the line. The desk reads "18%" off the bill; it used
            // to have to halve that and type 9% worth of rupees into a CGST box
            // and again into an SGST box, on every line.
            //
            // Blank is allowed and means "no rate recorded" — some purchases are
            // from unregistered suppliers and carry no GST at all. It is stored
            // as NULL, never 0, so a line nobody has rated is distinguishable
            // from one rated at nil.
            $rateGiven = $item['gst_rate'] ?? null;
            if ($rateGiven === '' || $rateGiven === null) {
                $gstRate = null;
            } elseif (!is_numeric($rateGiven)) {
                Response::error($label . ': GST % must be a number', 422);
            } else {
                $gstRate = round((float)$rateGiven, 2);
                if ($gstRate < 0 || $gstRate > 100) {
                    Response::error($label . ': GST % must be between 0 and 100', 422);
                }
            }

            // CGST + SGST or IGST is DERIVED from the place of supply, never
            // typed — migration 160 settled that, because guessing which pair a
            // tax document shows is not an option. The three columns stay
            // populated so the GST returns, the purchase dashboard and
            // ReportCatalog keep reading exactly what they always have.
            $tax = $gstRate === null ? 0.0 : round($money['amount'] * $gstRate / 100, 2);
            if ($interState) {
                $money['cgst'] = 0.0;
                $money['sgst'] = 0.0;
                $money['igst'] = $tax;
            } else {
                // Half each, with the rounding remainder given to CGST so the
                // two always add back to the line's tax to the paisa.
                $half = round($tax / 2, 2);
                $money['cgst'] = round($tax - $half, 2);
                $money['sgst'] = $half;
                $money['igst'] = 0.0;
            }

            // One row per line, carrying its quantity. A serialised asset line of
            // N is NOT split into N coded rows here: splitting made the saved
            // request disagree with the bill it was copied from — one line the
            // storekeeper typed came back as several, each with its own asset
            // code. The line stays one row; its N physical units are created and
            // serialised one at a time at RECEIVING, off this line's placeholder
            // (see AdminMptvGoodsReceiptController). A vehicle line is always one
            // unit — guarded above — so this quantity is 1 for it.
            $items[] = [
                'item_kind'    => $kind,
                // What "Add New Item -> Stocks" filled in, when the goods are
                // not in the catalogue yet. Ignored when they already are.
                'product'      => is_array($item['product'] ?? null) ? $item['product'] : [],
                'machine_id'   => $machineId,
                'vehicle_id'   => $vehicleId,
                'unit'         => $unit,
                'product_id'   => $productId,
                'product_name' => $productName,
                'quantity'     => $quantity,
                'uom'          => $uom,
                'rate'         => $money['rate'],
                'gst_rate'     => $gstRate,
                'amount'       => $money['amount'],
                'cgst'         => $money['cgst'],
                'sgst'         => $money['sgst'],
                'igst'         => $money['igst'],
                'notes'        => trim((string)($item['notes'] ?? '')) ?: null,
            ];
        }

        return $items;
    }

    /**
     * Turn every line into one that names a real sales item.
     *
     * Must be called INSIDE the transaction: a description nobody has bought
     * before creates a catalogue entry, and if the request itself then fails to
     * save, that entry has to go with it rather than being left behind for
     * somebody to find in Sales Items with nothing attached to it.
     *
     * An existing item is matched on name before a new one is created, so
     * typing "6F OFC cable" twice does not end up as two catalogue rows that
     * then report their stock separately.
     */
    private function resolveItems(array $items, int $tenantId, int $prId): array
    {
        foreach ($items as $i => $item) {
            $kind = (string)($item['item_kind'] ?? 'stock');

            if ($kind === 'machine') {
                if ((int)$item['machine_id'] <= 0) {
                    $items[$i]['machine_id'] = $this->createMachine($item['unit'], $tenantId, $prId);
                }
                continue;
            }
            if ($kind === 'vehicle') {
                if ((int)$item['vehicle_id'] <= 0) {
                    $items[$i]['vehicle_id'] = $this->createVehicle($item['unit'], $tenantId, $prId);
                }
                continue;
            }

            if ((int)$item['product_id'] > 0) continue;
            $items[$i]['product_id'] = $this->findOrCreateProduct($item, $tenantId);
        }
        return $items;
    }

    /**
     * The identity of a machine being bought — everything the Machines page
     * used to ask for a second time, asked once, here, where the delivery note
     * is already in somebody's hand.
     *
     * Nothing is created: this runs before the transaction opens.
     */
    private function validatedMachine(mixed $raw, string $label, int $tenantId): array
    {
        if (!is_array($raw)) Response::error($label . ': asset details are missing', 422);

        $make   = trim((string)($raw['make'] ?? ''));
        $model  = trim((string)($raw['model'] ?? ''));
        $name   = trim((string)($raw['name'] ?? ''));

        // Nothing here is mandatory when the item is ADDED. The serial and expiry
        // wait for receiving (migration 171), and the make, model and name are
        // optional too — a line can be labelled by any one of them, or by none,
        // and still get its own code. Receiving is where identity becomes
        // required. (Was: a Model or a Name had to be given here.)

        // A machine-kind line IS an asset — that is the wire meaning of the kind —
        // so it defaults to the asset pool and takes an `AST-` code, not the
        // stock template. Serialised STOCK is created down the goods-receipt path
        // instead, and stays `stock`.
        $class = (string)($raw['inventory_class'] ?? 'asset');
        $freq  = (string)($raw['maintenance_frequency'] ?? 'monthly');

        // Price and GST — migration 168; name and unit — migration 170. Blank
        // GST stays NULL: "nobody has said" falls back to the company default
        // at print time, and a stored 0 would print a tax invoice showing no
        // tax, which looks finished and is wrong.
        $gstRaw = $raw['gst_rate'] ?? null;
        $gst = ($gstRaw === null || $gstRaw === '') ? null : (float)$gstRaw;
        if ($gst !== null && ($gst < 0 || $gst > 100)) {
            Response::error($label . ': GST % must be between 0 and 100', 422);
        }

        $expiry = trim((string)($raw['expiry_date'] ?? ''));
        if ($expiry !== '') {
            $d = DateTimeImmutable::createFromFormat('!Y-m-d', $expiry);
            if (!$d || $d->format('Y-m-d') !== $expiry) {
                Response::error($label . ': expiry date must be a valid YYYY-MM-DD date', 422);
            }
        }

        // Keep the purchase path consistent with the Products, Machines and
        // Vehicles endpoints. This field used to accept arbitrary text here,
        // then fail inside the transaction when MariaDB tried to put more than
        // ten characters into machines.hsn_code — surfaced to the user only as
        // "Failed to create the purchase request". HSN/SAC is 4–8 digits; a
        // bad API payload now receives a useful 422 before anything is written.
        $hsn = strtoupper(trim((string)($raw['hsn_code'] ?? '')));
        if ($hsn !== '' && !preg_match('/^[0-9]{4,8}$/', $hsn)) {
            Response::error($label . ': HSN / SAC must be 4 to 8 digits', 422);
        }

        return [
            // Blank: always allocated by createMachine from the code sequence.
            'machine_id'    => '',
            'make'          => $make,
            // NULL, not '': the serial is unknown until the unit is received, and
            // the unique index tolerates any number of NULLs but not two ''s.
            'serial_no'     => null,
            'model'         => $model,
            'category'      => trim((string)($raw['category'] ?? '')),
            'name'          => $name,
            'unit'          => trim((string)($raw['unit'] ?? '')),
            'unit_price'    => max(0.0, (float)($raw['unit_price'] ?? 0)),
            'gst_rate'      => $gst,
            'hsn_code'      => $hsn,
            'expiry_date'   => $expiry !== '' ? $expiry : null,
            // The form no longer asks for either of these — the kind is chosen
            // at the top of it, and Category already answers what Item type did.
            // Both columns keep their defaults so nothing downstream that reads
            // them has to change.
            'item_type'     => trim((string)($raw['item_type'] ?? '')),
            'inventory_class' => in_array($class, Mptv::INVENTORY_CLASSES, true) ? $class : 'stock',
            'maintenance_frequency' => in_array($freq, Mptv::MAINTENANCE_FREQUENCIES, true) ? $freq : 'monthly',
        ];
    }

    private function validatedVehicle(mixed $raw, string $label, int $tenantId): array
    {
        if (!is_array($raw)) Response::error($label . ': vehicle details are missing', 422);

        // The registration is NOT asked here any more — a vehicle being ordered
        // has no plate yet. It is captured at receiving (migration 172), so a
        // Make or a Model is enough to label the line now. If a plate is supplied
        // anyway it is honoured, and only then checked for a clash.
        $registration = strtoupper(trim((string)($raw['registration'] ?? '')));
        $make  = trim((string)($raw['make'] ?? ''));
        $model = trim((string)($raw['model'] ?? ''));
        // Optional when adding: a vehicle line can be labelled by its make, its
        // model or neither and still take a VEH- code; the registration is
        // captured at receiving. (Was: a Make or a Model had to be given here.)

        if ($registration !== '') {
            $clash = Database::fetch(
                'SELECT vehicle_code FROM vehicles WHERE registration = ? AND tenant_id = ? LIMIT 1',
                [$registration, $tenantId]
            );
            if ($clash) {
                Response::error($label . ': ' . $registration . ' is already in the fleet as ' . $clash['vehicle_code'], 409);
            }
        }

        $type = (string)($raw['vehicle_type'] ?? 'bike');
        $priceRaw = $raw['unit_price'] ?? 0;
        if ($priceRaw === '' || $priceRaw === null) $priceRaw = 0;
        if (!is_numeric($priceRaw)) Response::error($label . ': vehicle price must be a number', 422);
        $price = (float)$priceRaw;
        if (!is_finite($price) || $price < 0 || $price > 9_999_999_999.99) {
            Response::error($label . ': vehicle price is outside the supported range', 422);
        }

        $gstRaw = $raw['gst_rate'] ?? null;
        $gst = null;
        if ($gstRaw !== null && $gstRaw !== '') {
            if (!is_numeric($gstRaw)) Response::error($label . ': vehicle GST must be a number', 422);
            $gst = (float)$gstRaw;
            if (!is_finite($gst) || $gst < 0 || $gst > 100) {
                Response::error($label . ': vehicle GST must be between 0 and 100', 422);
            }
        }

        return [
            // NULL until received — the unique index tolerates NULLs, not ''s.
            'registration' => $registration !== '' ? $registration : null,
            'make'         => $make,
            'model'        => $model,
            'vehicle_type' => in_array($type, Mptv::VEHICLE_TYPES, true) ? $type : 'bike',
            'unit_price'   => round($price, 2),
            'gst_rate'     => $gst !== null ? round($gst, 2) : null,
        ];
    }

    /**
     * Created `on_order`: bought, not arrived. The status is what stops it
     * being issued to a technician before it is physically in the store — the
     * movement ledger reads exactly this column.
     */
    private function createMachine(array $unit, int $tenantId, int $prId): int
    {
        $fields = [
            'tenant_id'             => $tenantId,
            'make'                  => $unit['make'],
            'serial_no'             => $unit['serial_no'],
            'model'                 => $unit['model'],
            'category'              => $unit['category'],
            'item_type'             => $unit['item_type'],
            'inventory_class'       => $unit['inventory_class'],
            'expiry_date'           => $unit['expiry_date'],
            'maintenance_frequency' => $unit['maintenance_frequency'],
            'status'                => 'on_order',
            'location_name'         => '',
            'purchase_request_id'   => $prId,
        ];

        // Guarded per migration: a build can reach a database that has not run
        // them, and an unknown column is a 500 rather than a blank field.
        if (self::hasColumn('machines', 'unit_price')) {
            $fields['unit_price'] = $unit['unit_price'];
        }
        if (self::hasColumn('machines', 'gst_rate')) {
            $fields['gst_rate'] = $unit['gst_rate'];
            $fields['hsn_code'] = $unit['hsn_code'];
        }
        if (self::hasColumn('machines', 'name')) {
            $fields['name'] = $unit['name'];
            $fields['unit'] = $unit['unit'];
        }

        // A code typed on the purchase is kept; an empty one is allocated from
        // the same MP-STB / MP-MDM sequence the Machines page uses, so units
        // bought here are not immediately distinguishable from any other.
        // The ITEM this unit is one of. Siblings share it, so the Items page can
        // name every row with one ITM number whatever kind it is, while the
        // per-unit AST/STK/VEH code goes on identifying the thing itself.
        // Blank on a server that has not run migration 183 — see nextItemCode.
        if (($unit['inventory_class'] ?? 'asset') !== 'stock') {
            $itemCode = Mptv::assetItemCode($tenantId, (string)($fields['name'] ?? ''));
            if ($itemCode !== '') $fields['item_code'] = $itemCode;
        }

        if (($unit['machine_id'] ?? '') !== '') {
            $fields['machine_id'] = $unit['machine_id'];
            return (int)Database::insert('machines', $fields);
        }

        [$id] = Mptv::insertWithCode(
            'machines', 'machine_id', Mptv::inventoryCodePrefix($unit['inventory_class'] ?? 'asset'), $tenantId, $fields
        );
        return (int)$id;
    }

    private function createVehicle(array $unit, int $tenantId, int $prId): int
    {
        $fields = [
            'tenant_id'           => $tenantId,
            'registration'        => $unit['registration'],
            'make'                => $unit['make'],
            'model'               => $unit['model'],
            'vehicle_type'        => $unit['vehicle_type'],
            // The vehicle workflow no longer assigns a hub. Keep the required
            // legacy column at its neutral value without exposing it as a field.
            'hub_id'              => 0,
            // Same reasoning as a machine: takeOut() refuses anything that is
            // not `active`, so a van on order cannot be driven off.
            'status'              => 'on_order',
            'purchase_request_id' => $prId,
        ];
        if (self::hasColumn('vehicles', 'unit_price')) {
            $fields['unit_price'] = $unit['unit_price'];
            $fields['gst_rate']   = $unit['gst_rate'];
        }

        [$id] = Mptv::insertWithCode('vehicles', 'vehicle_code', 'VEH', $tenantId, $fields);
        return (int)$id;
    }

    /**
     * Units that this purchase created and no longer asks for.
     *
     * Editing a request replaces its lines wholesale, so a machine line that
     * was deleted would otherwise leave a machine on order that nobody ordered.
     * Only ever removes units still sitting at `on_order` against THIS request:
     * once something has arrived it belongs to the inventory, not to the form
     * that happens to be open.
     */
    private function pruneOrphanUnits(int $prId, int $tenantId, array $items): void
    {
        $keptMachines = [0];
        $keptVehicles = [0];
        foreach ($items as $item) {
            if ((int)($item['machine_id'] ?? 0) > 0) $keptMachines[] = (int)$item['machine_id'];
            if ((int)($item['vehicle_id'] ?? 0) > 0) $keptVehicles[] = (int)$item['vehicle_id'];
        }

        Database::execute(
            'DELETE FROM machines
              WHERE tenant_id = ? AND purchase_request_id = ? AND status = ?
                AND id NOT IN (' . implode(',', array_fill(0, count($keptMachines), '?')) . ')',
            array_merge([$tenantId, $prId, 'on_order'], $keptMachines)
        );
        Database::execute(
            'DELETE FROM vehicles
              WHERE tenant_id = ? AND purchase_request_id = ? AND status = ?
                AND id NOT IN (' . implode(',', array_fill(0, count($keptVehicles), '?')) . ')',
            array_merge([$tenantId, $prId, 'on_order'], $keptVehicles)
        );
    }

    private function findOrCreateProduct(array $item, int $tenantId): int
    {
        $name = trim((string)$item['product_name']);

        $existing = Database::fetch(
            'SELECT id FROM products WHERE tenant_id = ? AND LOWER(name) = LOWER(?) ORDER BY id ASC LIMIT 1',
            [$tenantId, $name]
        );
        if ($existing) return (int)$existing['id'];

        // A starting price, not a stored total: `products.unit_price` is what
        // the next request pre-fills with, and the bill just told us what this
        // costs. Clamped because the column is DECIMAL(10,2) and a line total
        // may legitimately be larger than any single unit can hold.
        //
        // A price typed on the Add New Item form wins over the derived one:
        // somebody looking at a rate card knows better than a division.
        $details   = is_array($item['product'] ?? null) ? $item['product'] : [];
        $quantity  = (float)$item['quantity'];
        $unitPrice = $quantity > 0 ? round((float)$item['amount'] / $quantity, 2) : 0.0;
        if (isset($details['unit_price']) && is_numeric($details['unit_price']) && (float)$details['unit_price'] > 0) {
            $unitPrice = round((float)$details['unit_price'], 2);
        }
        if ($unitPrice > 99_999_999.99) $unitPrice = 99_999_999.99;

        // Not serialised: what gets typed in here is cable, stay wire and
        // connectors - things received as a quantity. Anything that needs a
        // serial number per unit is set that way on the Sales Item itself,
        // where somebody is looking at the decision rather than at a bill.
        $fields = [
            'tenant_id'     => $tenantId,
            'name'          => $name,
            'category'      => trim((string)($details['category'] ?? '')),
            'description'   => trim((string)($details['description'] ?? '')),
            'unit'          => trim((string)($details['unit'] ?? '')) ?: ($item['uom'] !== '' ? $item['uom'] : 'Piece'),
            'unit_price'    => $unitPrice,
            // Stock on hand stays at zero here on purpose: buying something is
            // not receiving it. The quantity arrives through a goods receipt.
            'stock_qty'     => 0,
            'is_active'     => 1,
            'is_serialised' => !empty($details['is_serialised']) ? 1 : 0,
        ];

        // Migration 160's rate, when the Add New Item form supplied one. NULL
        // stays NULL: "nobody has said" falls back to the company default at
        // print time, and a stored 0 would print a tax invoice showing no tax.
        if (self::hasColumn('products', 'gst_rate') && array_key_exists('gst_rate', $details)) {
            $raw = $details['gst_rate'];
            $fields['gst_rate'] = ($raw === null || $raw === '') ? null : round((float)$raw, 2);
        }
        if (self::hasColumn('products', 'hsn_code') && array_key_exists('hsn_code', $details)) {
            $hsn = strtoupper(trim((string)$details['hsn_code']));
            if ($hsn !== '' && !preg_match('/^[0-9]{4,8}$/', $hsn)) {
                Response::error('An HSN code is 4 to 8 digits', 422);
            }
            $fields['hsn_code'] = $hsn;
        }

        // A hand-typed SKU is kept when it is free; otherwise the ITM sequence
        // allocates one rather than failing a save over a code nobody chose.
        $sku = trim((string)($details['sku'] ?? ''));
        if ($sku !== '') {
            $taken = Database::fetch(
                'SELECT id FROM products WHERE sku = ? AND tenant_id = ? LIMIT 1',
                [$sku, $tenantId]
            );
            if (!$taken) {
                $fields['sku'] = $sku;
                return (int)Database::insert('products', $fields);
            }
        }

        [$id] = Mptv::insertProductWithItemCode($tenantId, $fields);

        return (int)$id;
    }

    /** Who sold it to us. Blank is legal — a request often predates the quote. */
    private function validatedVendor(array $body): ?string
    {
        $vendor = trim((string)($body['vendor'] ?? ''));
        if (mb_strlen($vendor) > 150) {
            Response::error('The supplier name cannot be longer than 150 characters', 422);
        }
        return $vendor !== '' ? $vendor : null;
    }

    /** Blank until the goods are billed, so an empty bill number is legal. */
    private function validatedBillNo(array $body): string
    {
        $billNo = trim((string)($body['bill_no'] ?? ''));
        if (mb_strlen($billNo) > 60) {
            Response::error('The bill number cannot be longer than 60 characters', 422);
        }
        return $billNo;
    }

    /** Whether migration 207 (request → order) has run. */
    private static function hasPurchaseFlow(): bool
    {
        return self::hasColumn('purchase_requests', 'po_number');
    }

    /** When the requester needs it. Blank is legal and means "no date given". */
    private function validatedNeededBy(array $body): ?string
    {
        $value = trim((string)($body['needed_by'] ?? ''));
        if ($value === '') return null;
        $this->validateDate($value, 'Needed by');
        return $value;
    }

    /**
     * An order's own terms. Blank means "use the default from Settings" and is
     * stored as NULL, so changing the default later reaches every order that
     * never had its own.
     */
    private function validatedTerms(array $body): ?string
    {
        $terms = trim((string)($body['terms'] ?? ''));
        if (mb_strlen($terms) > 4000) Response::error('Terms & conditions cannot be longer than 4000 characters', 422);
        return $terms !== '' ? $terms : null;
    }

    /** An order is a price agreed with a vendor — every line needs its rate. */
    private function assertLinesPriced(array $items): void
    {
        foreach ($items as $i => $item) {
            if ((float)($item['amount'] ?? 0) <= 0) {
                $name = (string)($item['product_name'] ?? '') ?: 'line ' . ($i + 1);
                Response::error('Enter the rate for ' . $name . ' — an order needs a price on every line', 422);
            }
        }
    }

    /** Everything an order needs before it is confirmed: a vendor, lines, a price on each. */
    private function assertOrderReady(int $id, int $tenantId): void
    {
        $pr = Database::fetch('SELECT vendor_id FROM purchase_requests WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (self::hasColumn('purchase_requests', 'vendor_id') && (int)($pr['vendor_id'] ?? 0) <= 0) {
            Response::error('Choose the vendor before confirming the order', 422);
        }
        $this->assertSavedLinesPriced($id, $tenantId);
    }

    /** The lines already saved on a purchase each carry a price. */
    private function assertSavedLinesPriced(int $id, int $tenantId): void
    {
        $lines = Database::fetchAll(
            'SELECT i.amount, p.name AS product_name FROM purchase_request_items i
               LEFT JOIN products p ON p.id = i.product_id AND p.tenant_id = i.tenant_id
              WHERE i.purchase_request_id = ? AND i.tenant_id = ? ORDER BY i.id',
            [$id, $tenantId]
        );
        if ($lines === []) Response::error('An order needs at least one line', 422);
        $this->assertLinesPriced($lines);
    }

    /**
     * Is migration 140 on this database yet?
     *
     * Asked once per column per request. Purchases is opened every day by
     * somebody holding a delivery, so a build that reaches the server ahead of
     * its migration should cost the new fields, not the page.
     */
    /**
     * The vendor join, only where migration 156 has been applied.
     *
     * Guarded the way every other post-140 column on this table is, so a
     * database that has the code but not the migration keeps working instead of
     * throwing "unknown column" on the purchases list.
     */
    private static function vendorJoin(): string
    {
        return self::hasColumn('purchase_requests', 'vendor_id')
            ? ' LEFT JOIN mptv_vendors mv ON mv.id = pr.vendor_id AND mv.tenant_id = pr.tenant_id'
            : '';
    }

    /** Leading comma included, so it can be appended to a select list. */
    private static function vendorNameSelect(): string
    {
        return self::hasColumn('purchase_requests', 'vendor_id')
            ? ', mv.name AS vendor_name, mv.vendor_code AS vendor_code'
            : '';
    }

    /** Extra supplier fields only the printable single-order read needs. */
    private static function vendorDocumentSelect(): string
    {
        return self::hasColumn('purchase_requests', 'vendor_id')
            ? ', mv.gstin AS vendor_gstin, mv.address AS vendor_address,
                 mv.city AS vendor_city, mv.state AS vendor_state, mv.pincode AS vendor_pincode'
            : '';
    }

    /**
     * A vendor id from the body, checked against this tenant's vendor list.
     *
     * Returns null both when the caller sent nothing and when they sent an
     * explicit blank — "no vendor chosen" is a legitimate state for a request
     * raised before the bill arrives.
     */
    private function validatedVendorId(array $body, int $tenantId): ?int
    {
        if (!array_key_exists('vendor_id', $body)) return null;
        $raw = $body['vendor_id'];
        if ($raw === null || $raw === '' || (int)$raw === 0) return null;

        if (filter_var($raw, FILTER_VALIDATE_INT) === false) {
            Response::error('Vendor must be chosen from the list', 422);
        }
        $id  = (int)$raw;
        $row = Database::fetch(
            'SELECT id FROM mptv_vendors WHERE id = ? AND tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        );
        if (!$row) Response::error('That vendor is not on the vendor list', 422);
        return $id;
    }

    /**
     * Keep the vendor ledger agreeing with this purchase request.
     *
     * ONE `purchase` line per request, carrying the bill total, and only once
     * the request is past approval — a draft is not yet a payable, and posting
     * one would put money on a vendor's account for goods nobody has agreed to
     * buy. Re-run after every save, so:
     *
     *   - editing the lines corrects the amount instead of adding a second row;
     *   - changing the vendor moves the debt rather than owing both of them;
     *   - sending a request back to draft, or rejecting it, removes the line.
     *
     * Payments are NOT touched here. They are the desk's own entries and must
     * survive their purchase being re-costed.
     *
     * Never throws: a ledger that cannot be written must not fail the purchase
     * it is describing. Same rule as Mptv::logTicketNote().
     */
    private function syncVendorLedger(int $prId, int $tenantId, Request $request): void
    {
        if (!self::hasColumn('purchase_requests', 'vendor_id')) return;

        try {
            $pr = Database::fetch(
                'SELECT id, pr_number, vendor_id, status, request_date, bill_no'
                . (self::hasPurchaseFlow() ? ', po_number' : '') . '
                   FROM purchase_requests WHERE id = ? AND tenant_id = ? LIMIT 1',
                [$prId, $tenantId]
            );
            if (!$pr) return;

            // Everything from approval onwards is a commitment to pay — including
            // an order whose goods are part-way in. Leaving partially_received out
            // (as this did) meant editing such an order deleted its payable.
            $billable = in_array((string)$pr['status'], ['approved', 'partially_received', 'purchased'], true);
            $vendorId = $pr['vendor_id'] !== null ? (int)$pr['vendor_id'] : 0;

            VendorLedger::clearPurchase($tenantId, $prId);

            if (!$billable || $vendorId <= 0) return;

            $total = (float)Database::fetch(
                'SELECT ' . self::totalSql() . ' AS t FROM purchase_request_items i
                  WHERE i.purchase_request_id = ? AND i.tenant_id = ?',
                [$prId, $tenantId]
            )['t'];
            if ($total <= 0) return;

            VendorLedger::post($tenantId, $vendorId, 'purchase', round($total, 2), (string)$pr['request_date'], [
                'payment_method'      => '',
                // The supplier's bill once it is known, the PO number until then.
                'reference'           => (string)($pr['bill_no'] ?? '') ?: ((string)($pr['po_number'] ?? '') ?: (string)$pr['pr_number']),
                'purchase_request_id' => $prId,
                'created_by'          => (int)($request->user['user_id'] ?? 0) ?: null,
            ]);
        } catch (\Throwable $e) {
            error_log('[PurchaseRequest] vendor ledger sync failed for PR ' . $prId . ': ' . $e->getMessage());
        }
    }

    private static function hasColumn(string $table, string $column): bool
    {
        static $cache = [];
        $key = $table . '.' . $column;
        if (isset($cache[$key])) return $cache[$key];
        try {
            $row = Database::fetch(
                'SELECT COUNT(*) AS c FROM information_schema.COLUMNS
                  WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?',
                [$table, $column]
            );
            return $cache[$key] = ((int)($row['c'] ?? 0)) > 0;
        } catch (\Throwable $e) {
            error_log('[PurchaseRequest] column probe failed for ' . $key . ': ' . $e->getMessage());
            return $cache[$key] = false;
        }
    }

    private function validateDate(string $value, string $field): void
    {
        $date = DateTimeImmutable::createFromFormat('!Y-m-d', $value);
        if (!$date || $date->format('Y-m-d') !== $value) {
            Response::error($field . ' must be a valid YYYY-MM-DD date', 422);
        }
    }

    /** Caller must already be inside a transaction. */
    private function replaceItems(int $prId, int $tenantId, array $items): void
    {
        Database::execute(
            'DELETE FROM purchase_request_items WHERE purchase_request_id = ? AND tenant_id = ?',
            [$prId, $tenantId]
        );
        $hasMoney = self::hasColumn('purchase_request_items', 'amount');

        foreach ($items as $item) {
            $row = [
                'tenant_id'           => $tenantId,
                'purchase_request_id' => $prId,
                // A machine or vehicle line has no sales item behind it, and
                // migration 141 made the column nullable for exactly that.
                'product_id'          => ((int)$item['product_id']) > 0 ? $item['product_id'] : null,
                'quantity'            => $item['quantity'],
                'notes'               => $item['notes'],
            ];
            if (self::hasColumn('purchase_request_items', 'item_kind')) {
                $row['item_kind']  = $item['item_kind'] ?? 'stock';
                $row['machine_id'] = ((int)($item['machine_id'] ?? 0)) > 0 ? (int)$item['machine_id'] : null;
                $row['vehicle_id'] = ((int)($item['vehicle_id'] ?? 0)) > 0 ? (int)$item['vehicle_id'] : null;
            }
            // `estimated_unit_price` is not written any more - see migration 140.
            // The bill's own amount is kept instead of a per-unit figure derived
            // from it, because the derived figure cannot be multiplied back.
            if ($hasMoney) {
                $row['uom']    = $item['uom'];
                $row['amount'] = $item['amount'];
                $row['cgst']   = $item['cgst'];
                $row['sgst']   = $item['sgst'];
                $row['igst']   = $item['igst'];
            }
            // Migration 170. Guarded on its own column: a build can reach a
            // database that has not run it, and the line still saves with the
            // derived tax amounts above rather than failing on an unknown column.
            if (self::hasColumn('purchase_request_items', 'gst_rate')) {
                $row['gst_rate'] = $item['gst_rate'];
                $row['rate']     = $item['rate'];
            }
            Database::insert('purchase_request_items', $row);
        }
    }

    /**
     * The lines, with what has arrived against each of them.
     *
     * The ordered side and the received side are read together because nobody
     * looking at a purchase wants one without the other: "20 ordered" is not an
     * answer to "what is still coming". Both come from
     * AdminMptvGoodsReceiptController::lineState(), so the receiving screen and this
     * one can never disagree about what is outstanding.
     */
    /**
     * The label a purchase line shows — its TYPE, not a unit.
     *
     * A purchase is written against an item, and its serialised units do not
     * exist until receiving, so an asset line reads "UPS" and a vehicle line
     * "Bajaj Maxima" — the names the Items page groups by — never AST-0009 or a
     * plate. Stock is already a single catalogue name. Falls back through make +
     * model to the code only when nothing better was ever recorded.
     */
    private static function lineTypeLabel(array $r, string $kind): ?string
    {
        if ($kind === 'machine') {
            $name = trim((string)($r['machine_name'] ?? ''));
            if ($name !== '') return $name;
            $mm = trim(((string)($r['machine_make'] ?? '')) . ' ' . ((string)($r['machine_model'] ?? '')));
            if ($mm !== '') return $mm;
            return $r['machine_code'] ?? 'Asset';
        }
        if ($kind === 'vehicle') {
            $mm = trim(((string)($r['vehicle_make'] ?? '')) . ' ' . ((string)($r['vehicle_model'] ?? '')));
            if ($mm !== '') return $mm;
            $reg = trim((string)($r['registration'] ?? ''));
            if ($reg !== '') return $reg;
            return $r['vehicle_code'] ?? 'Vehicle';
        }
        return $r['product_name'] ?? null;
    }

    private function items(int $prId, int $tenantId): array
    {
        $rows = AdminMptvGoodsReceiptController::lineState($prId, $tenantId);

        return array_map(static function (array $r): array {
            $amount = (float)($r['amount'] ?? 0);
            $cgst   = (float)($r['cgst']   ?? 0);
            $sgst   = (float)($r['sgst']   ?? 0);
            $igst   = (float)($r['igst']   ?? 0);
            $kind   = (string)($r['item_kind'] ?? 'stock');

            return [
                'id'            => (int)$r['id'],
                // Which pool the goods land in — stock, a machine, or a vehicle.
                'item_kind'     => $kind,
                'product_id'    => $r['product_id'] !== null ? (int)$r['product_id'] : 0,
                'machine_id'    => $r['machine_id'] !== null ? (int)$r['machine_id'] : null,
                'vehicle_id'    => $r['vehicle_id'] !== null ? (int)$r['vehicle_id'] : null,
                // What to call this line on screen. A purchase names an ITEM, not
                // a unit, so an asset or vehicle line shows its TYPE — the name the
                // Items page groups by — never the serial-unit code, which belongs
                // to receiving. Stock is already its own catalogue name.
                'product_name'  => self::lineTypeLabel($r, $kind),
                'sku'           => $r['sku'] ?? null,
                'machine_code'  => $r['machine_code'] ?? null,
                'machine_status'=> $r['machine_status'] ?? null,
                // Whether the order named a Make. Blank means receiving asks for
                // one alongside the Serial No (migration 171).
                'machine_make'  => $r['machine_make'] ?? null,
                'machine_serial'=> $r['machine_serial'] ?? null,
                'registration'  => $r['registration'] ?? null,
                'vehicle_make'  => $r['vehicle_make'] ?? null,
                'vehicle_model' => $r['vehicle_model'] ?? null,
                'vehicle_type'  => $r['vehicle_type'] ?? null,
                'vehicle_status'=> $r['vehicle_status'] ?? null,
                // The unit the line was bought in, falling back to the item's own
                // unit for the rows written before migration 140.
                'uom'           => ($r['uom'] ?? '') !== '' ? $r['uom'] : ($r['unit'] ?? ''),
                'unit'          => $r['unit'] ?? null,
                // Decides where receiving puts it: a machine per unit, or stock.
                'is_serialised' => (int)($r['is_serialised'] ?? 0) === 1,
                'quantity'      => (float)$r['quantity'],
                // Summed from the receipts that are not void — never stored.
                'qty_received'  => (float)($r['qty_received'] ?? 0),
                'outstanding'   => (float)($r['outstanding'] ?? 0),
                'amount'        => $amount,
                // Migration 170. NULL means the line predates the rate being
                // recorded, or came from a supplier charging no GST — it is not
                // the same claim as 0%, which is a line taxed at nil.
                'gst_rate'      => isset($r['gst_rate']) && $r['gst_rate'] !== null ? (float)$r['gst_rate'] : null,
                'rate'          => isset($r['rate']) && $r['rate'] !== null ? (float)$r['rate'] : null,
                'cgst'          => $cgst,
                'sgst'          => $sgst,
                'igst'          => $igst,
                // Computed, never stored.
                'line_total'    => round($amount + $cgst + $sgst + $igst, 2),
                'notes'         => $r['notes'],
            ];
        }, $rows);
    }

    /**
     * Every delivery booked in against this purchase, newest first.
     *
     * Void receipts are listed too. A struck-through GRN is the record of a
     * mistake being corrected, and hiding it makes the numbering look like it
     * has holes in it.
     */
    private function receipts(int $prId, int $tenantId): array
    {
        if (!AdminMptvGoodsReceiptController::tableExists()) return [];

        $rows = Database::fetchAll(
            'SELECT gr.id, gr.grn_number, gr.received_on, gr.status, gr.notes, gr.created_at,'
                    . (self::hasColumn('mptv_goods_receipts', 'supplier_bill_no') ? ' gr.supplier_bill_no,' : '') . '
                    e.name AS received_by_name,
                    (SELECT COUNT(*) FROM mptv_goods_receipt_lines gl WHERE gl.goods_receipt_id = gr.id) AS line_count,
                    (SELECT COALESCE(SUM(gl.quantity), 0) FROM mptv_goods_receipt_lines gl WHERE gl.goods_receipt_id = gr.id) AS total_quantity
               FROM mptv_goods_receipts gr
               LEFT JOIN employees e ON e.id = gr.received_by AND e.tenant_id = gr.tenant_id
              WHERE gr.purchase_request_id = ? AND gr.tenant_id = ?
              ORDER BY gr.id DESC',
            [$prId, $tenantId]
        );

        return array_map(static fn(array $r): array => [
            'id'               => (int)$r['id'],
            'grn_number'       => $r['grn_number'],
            'received_on'      => $r['received_on'],
            // The supplier's bill that came with this delivery (migration 207).
            'supplier_bill_no' => $r['supplier_bill_no'] ?? null,
            'status'           => $r['status'],
            'notes'            => $r['notes'],
            'received_by_name' => $r['received_by_name'] ?? null,
            'line_count'       => (int)$r['line_count'],
            'total_quantity'   => (float)$r['total_quantity'],
            'created_at'       => $r['created_at'],
        ], $rows);
    }

    /**
     * The parts of a request a confirmer may change, in a form that can be
     * compared: who it is bought from, when it is needed, and each line's
     * quantity, unit, rate and GST. Lines are keyed by what they buy rather
     * than by id, because saving edits rewrites the line rows.
     */
    private function reviewSnapshot(int $id, int $tenantId): array
    {
        $head = Database::fetch(
            'SELECT pr.needed_by, pr.notes' . (self::hasColumn('purchase_requests', 'vendor_id') ? ', v.name AS vendor_name' : '')
            . (self::hasColumn('purchase_requests', 'vendor') ? ', pr.vendor' : '')
            . ' FROM purchase_requests pr'
            . (self::hasColumn('purchase_requests', 'vendor_id') ? ' LEFT JOIN mptv_vendors v ON v.id = pr.vendor_id' : '')
            . ' WHERE pr.id = ? AND pr.tenant_id = ? LIMIT 1',
            [$id, $tenantId]
        ) ?: [];
        $lines = [];
        foreach ($this->items($id, $tenantId) as $it) {
            $key = $it['item_kind'] . ':' . ($it['product_id'] ?: strtolower(trim((string)$it['product_name'])));
            $lines[$key] = [
                'name' => (string)$it['product_name'],
                'qty'  => (float)$it['quantity'],
                'uom'  => (string)$it['uom'],
                'rate' => $it['rate'],
                'gst'  => $it['gst_rate'],
            ];
        }
        return [
            'vendor'    => trim((string)($head['vendor_name'] ?? $head['vendor'] ?? '')),
            'needed_by' => (string)($head['needed_by'] ?? ''),
            'notes'     => trim((string)($head['notes'] ?? '')),
            'lines'     => $lines,
        ];
    }

    /** Plain sentences for every difference between two review snapshots. */
    private static function describeChanges(array $a, array $b): array
    {
        $num  = static fn($v): string => $v === null ? 'not set' : rtrim(rtrim(number_format((float)$v, 3, '.', ''), '0'), '.');
        $show = static fn(string $v): string => $v === '' ? 'not set' : $v;
        $out = [];
        if ($a['vendor'] !== $b['vendor'])       $out[] = 'Vendor: ' . $show($a['vendor']) . ' → ' . $show($b['vendor']);
        if ($a['needed_by'] !== $b['needed_by']) $out[] = 'Needed by: ' . $show($a['needed_by']) . ' → ' . $show($b['needed_by']);
        if ($a['notes'] !== $b['notes'])         $out[] = 'Notes changed';
        foreach ($a['lines'] as $k => $l) {
            if (!isset($b['lines'][$k])) { $out[] = 'Removed: ' . $l['name'] . ' × ' . $num($l['qty']); continue; }
            $n = $b['lines'][$k];
            if (abs($l['qty'] - $n['qty']) > 0.0005) $out[] = $l['name'] . ': quantity ' . $num($l['qty']) . ' → ' . $num($n['qty']);
            if ($l['uom'] !== $n['uom'])             $out[] = $l['name'] . ': unit ' . $show($l['uom']) . ' → ' . $show($n['uom']);
            if (($l['rate'] === null) !== ($n['rate'] === null) || ($l['rate'] !== null && abs((float)$l['rate'] - (float)$n['rate']) > 0.005)) {
                $out[] = $l['name'] . ': rate ' . $num($l['rate']) . ' → ' . $num($n['rate']);
            }
            if (($l['gst'] === null) !== ($n['gst'] === null) || ($l['gst'] !== null && abs((float)$l['gst'] - (float)$n['gst']) > 0.005)) {
                $out[] = $l['name'] . ': GST ' . ($l['gst'] === null ? 'not set' : $num($l['gst']) . '%') . ' → ' . ($n['gst'] === null ? 'not set' : $num($n['gst']) . '%');
            }
        }
        foreach ($b['lines'] as $k => $n) {
            if (!isset($a['lines'][$k])) $out[] = 'Added: ' . $n['name'] . ' × ' . $num($n['qty']);
        }
        return $out;
    }

    private function fetchHeader(int $id, int $tenantId): ?array
    {
        return Database::fetch(
            // The list deliberately does not carry the taxable/tax split: it is
            // three more correlated subqueries per row for two numbers nobody
            // reads until they open the request.
            "SELECT pr.*, e.name AS requested_by_name,
                    (SELECT " . self::totalSql() . "
                       FROM purchase_request_items i
                      WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id) AS estimated_total,
                    (SELECT " . self::taxableSql() . "
                       FROM purchase_request_items i
                      WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id) AS taxable_total,
                    (SELECT " . self::taxSql() . "
                       FROM purchase_request_items i
                      WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id) AS tax_total,
                    (SELECT COUNT(*) FROM purchase_request_items i
                      WHERE i.purchase_request_id = pr.id AND i.tenant_id = pr.tenant_id) AS item_count
                    " . self::vendorNameSelect() . self::vendorDocumentSelect()
                      . (self::hasPurchaseFlow() ? ', ce.name AS confirmed_by_name, se.name AS sent_by_name' : '') . "
               FROM purchase_requests pr
               LEFT JOIN employees e ON e.id = pr.requested_by AND e.tenant_id = pr.tenant_id
               " . self::vendorJoin()
                 . (self::hasPurchaseFlow()
                     ? ' LEFT JOIN employees ce ON ce.id = pr.confirmed_by AND ce.tenant_id = pr.tenant_id
                         LEFT JOIN employees se ON se.id = pr.sent_by AND se.tenant_id = pr.tenant_id'
                     : '') . "
              WHERE pr.id = ? AND pr.tenant_id = ? LIMIT 1",
            [$id, $tenantId]
        );
    }

    /** Before migration 140 the whole of a request was taxable and none of it was tax. */
    private static function taxableSql(): string
    {
        return self::hasColumn('purchase_request_items', 'amount')
            ? 'COALESCE(SUM(i.amount), 0)'
            : 'COALESCE(SUM(i.quantity * i.estimated_unit_price), 0)';
    }

    private static function taxSql(): string
    {
        return self::hasColumn('purchase_request_items', 'amount')
            ? 'COALESCE(SUM(i.cgst + i.sgst + i.igst), 0)'
            : '0';
    }

    private function format(?array $row): array
    {
        if (!$row) return [];
        return [
            'id'                => (int)$row['id'],
            'pr_number'         => $row['pr_number'],
            'internal_bill_number' => $row['internal_bill_number'] ?? $this->internalBillNumber((string)$row['pr_number']),
            'requested_by'      => (int)$row['requested_by'],
            'requested_by_name' => $row['requested_by_name'] ?? null,
            'request_date'      => $row['request_date'],
            'bill_no'           => $row['bill_no'] ?? '',
            'vendor'            => $row['vendor'] ?? null,
            'vendor_id'         => isset($row['vendor_id']) && $row['vendor_id'] !== null ? (int)$row['vendor_id'] : null,
            'vendor_name'       => $row['vendor_name'] ?? ($row['vendor'] ?? null),
            'vendor_code'       => $row['vendor_code'] ?? null,
            'vendor_gstin'      => $row['vendor_gstin'] ?? null,
            'vendor_address'    => $row['vendor_address'] ?? null,
            'vendor_city'       => $row['vendor_city'] ?? null,
            'vendor_state'      => $row['vendor_state'] ?? null,
            'vendor_pincode'    => $row['vendor_pincode'] ?? null,
            'status'            => $row['status'],
            // Migration 207 — the request/order split. `stage` is the one word
            // the screens branch on: a record is an order once it has a PO
            // number (a cancelled order stays an order, struck through).
            'po_number'         => $row['po_number'] ?? null,
            'origin'            => $row['origin'] ?? 'request',
            'stage'             => !empty($row['po_number']) || !in_array((string)$row['status'], self::REQUEST_STATUSES, true)
                                     ? 'order' : 'request',
            'needed_by'         => $row['needed_by'] ?? null,
            'confirmed_by_name' => $row['confirmed_by_name'] ?? null,
            'confirmed_at'      => $row['confirmed_at'] ?? null,
            'sent_at'           => $row['sent_at'] ?? null,
            'sent_by_name'      => $row['sent_by_name'] ?? null,
            'review_note'       => $row['review_note'] ?? null,
            // What the confirmer changed from the request (migration 208).
            'confirm_changes'   => !empty($row['confirm_changes']) ? (json_decode((string)$row['confirm_changes'], true) ?: []) : [],
            // NULL = this order follows the default terms in Settings.
            'terms'             => $row['terms'] ?? null,
            'notes'             => $row['notes'],
            // Tax inclusive - what the bill says to pay. The two halves of it
            // are only selected by fetchHeader(), so they are null in a list.
            'estimated_total'   => (float)($row['estimated_total'] ?? 0),
            'taxable_total'     => isset($row['taxable_total']) ? (float)$row['taxable_total'] : null,
            'tax_total'         => isset($row['tax_total'])     ? (float)$row['tax_total']     : null,
            'item_count'        => (int)($row['item_count'] ?? 0),
            'item_summary'      => $row['item_summary'] ?? null,
            'created_at'        => $row['created_at'],
            'updated_at'        => $row['updated_at'] ?? null,
        ];
    }

    private function internalBillNumber(string $prCode): string
    {
        $dash = strrpos($prCode, '-');
        $number = $dash === false ? 0 : (int)substr($prCode, $dash + 1);
        return 'PB-' . str_pad((string)$number, 4, '0', STR_PAD_LEFT);
    }

    // ── v2 §6.9 — purchase order upload ──────────────────────────────────────

    /**
     * Attach the signed PO (or a supplier quote) to a purchase request.
     *
     * Stored against the PR through the shared `attachments` table rather than a
     * `po_file_path` column, because a PR legitimately collects more than one
     * document over its life — a quote, then the signed order, then the invoice
     * — and a single column would silently overwrite the previous one.
     *
     * POST   /admin/mptv-purchase-requests/{id}/documents
     * GET    /admin/mptv-purchase-requests/{id}/documents
     * DELETE /admin/mptv-purchase-requests/{id}/documents/{attachment_id}
     */
    public function documents(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $pr = Database::fetch('SELECT id FROM purchase_requests WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$pr) Response::error('Purchase request not found', 404);

        Response::success($this->documentList($id, $tenantId));
    }

    public function uploadDocument(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $pr = Database::fetch('SELECT id, pr_number FROM purchase_requests WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$pr) Response::error('Purchase request not found', 404);
        if (empty($_FILES['file'])) Response::error('No file was uploaded', 422);

        // Free-form so a site can file a quote, a PO and an invoice separately
        // without needing a code change for each new kind of paperwork.
        $category = strtolower(trim((string)($_POST['category'] ?? 'purchase-order'))) ?: 'purchase-order';

        try {
            $stored = FileStore::put('purchase-order', $_FILES['file'], 'mptv');
            FileStore::createAttachment(
                'purchase_request', $id, $category, $stored,
                (int)($request->user['user_id'] ?? 0) ?: null
            );
        } catch (\Throwable $e) {
            error_log('[PR] document upload failed: ' . $e->getMessage());
            Response::error($e->getMessage() ?: 'Could not store that file', 422);
        }

        Response::success($this->documentList($id, $tenantId), 'Document attached', 201);
    }

    public function deleteDocument(Request $request): void
    {
        $id       = (int)$request->param('id');
        $attId    = (int)$request->param('attachment_id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(
            "SELECT attachment_id, file_path FROM attachments
              WHERE attachment_id = ? AND entity_type = 'purchase_request' AND entity_id = ? AND tenant_id = ? LIMIT 1",
            [$attId, $id, $tenantId]
        );
        if (!$row) Response::error('Document not found', 404);

        Database::execute('DELETE FROM attachments WHERE attachment_id = ? AND tenant_id = ?', [$attId, $tenantId]);
        try { FileStore::deleteLocal((string)$row['file_path']); } catch (\Throwable $e) {}

        Response::success($this->documentList($id, $tenantId), 'Document removed');
    }

    private function documentList(int $prId, int $tenantId): array
    {
        $rows = Database::fetchAll(
            "SELECT attachment_id, category, original_name, mime_type, size_bytes, created_at
               FROM attachments
              WHERE entity_type = 'purchase_request' AND entity_id = ? AND tenant_id = ?
              ORDER BY created_at DESC",
            [$prId, $tenantId]
        );
        return array_map(static fn(array $r): array => [
            'attachment_id' => (int)$r['attachment_id'],
            'category'      => $r['category'],
            'original_name' => $r['original_name'],
            'mime_type'     => $r['mime_type'],
            'size_bytes'    => $r['size_bytes'] !== null ? (int)$r['size_bytes'] : null,
            'created_at'    => $r['created_at'],
        ], $rows);
    }
}
