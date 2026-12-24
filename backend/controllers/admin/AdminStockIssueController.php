<?php
declare(strict_types=1);

/**
 * MP TV v2 §7.3 — "Return Item: field technician takes the item out and brings it back in."
 *
 * The serialised half of this is `machine_movements` — one unit, out and back,
 * matched on its serial (§6.5). This is the other half: cable by the metre,
 * connectors by the handful, none of it individually identifiable.
 *
 * The number that matters is what a technician still owes:
 *     outstanding = qty_issued - qty_returned - qty_consumed
 * computed, never stored. Consumed material is legitimately gone — installed at
 * a customer — and folding it into "returned" would make the books balance while
 * hiding usage, whereas folding it into "outstanding" would chase a technician
 * for cable they correctly used.
 *
 * GET    /admin/stock-issues                — list (employee_id, open, ticket_id)
 * GET    /admin/stock-issues/{id}           — one issue, for its detail page
 * GET    /admin/stock-issues/outstanding    — what is still out, per technician
 * POST   /admin/stock-issues                — issue stock to a technician
 * POST   /admin/stock-issues/{id}/return    — take some back / record consumption
 * DELETE /admin/stock-issues/{id}           — remove a mis-keyed issue
 */
class AdminStockIssueController
{
    /** Split so the list count can skip the select list — see ListQuery. */
    private const SELECT_COLUMNS = "si.*, p.name AS product_name, p.sku AS product_sku,
               e.name AS employee_name, t.ticket_number";

    private const FROM_BASE = "FROM stock_issues si
          LEFT JOIN products  p ON p.id = si.product_id  AND p.tenant_id = si.tenant_id
          LEFT JOIN employees e ON e.id = si.employee_id AND e.tenant_id = si.tenant_id
          LEFT JOIN tickets   t ON t.id = si.ticket_id   AND t.tenant_id = si.tenant_id";

    private const SELECT_BASE = 'SELECT ' . self::SELECT_COLUMNS . ' ' . self::FROM_BASE;

    /** Sortable columns — a whitelist keyed by what the client sends. */
    private const SORTABLE = [
        'issued_at'  => 'si.issued_at',
        'product'    => 'p.name',
        'sku'        => 'p.sku',
        'technician' => 'e.name',
        'ticket'     => 't.ticket_number',
        'issued'     => 'si.qty_issued',
        'returned'   => 'si.qty_returned',
        'consumed'   => 'si.qty_consumed',
        'outstanding'=> '(si.qty_issued - si.qty_returned - si.qty_consumed)',
        'closed_at'  => 'si.closed_at',
    ];

    public function index(Request $request): void
    {
        $tenantId = Database::tenantId();
        $sql      = self::FROM_BASE . ' WHERE si.tenant_id = ?';
        $params   = [$tenantId];

        // §5 — a technician sees what THEY are holding, not the company's.
        if ($ownId = Mptv::scopeToOwnEmployee($request)) {
            $sql .= ' AND si.employee_id = ?';
            $params[] = $ownId;
        }
        if ($e = $request->query('employee_id')) { $sql .= ' AND si.employee_id = ?'; $params[] = (int)$e; }
        if ($t = $request->query('ticket_id'))   { $sql .= ' AND si.ticket_id = ?';   $params[] = (int)$t; }
        if ($p = $request->query('product_id'))  { $sql .= ' AND si.product_id = ?'; $params[] = (int)$p; }
        if ($request->query('open') === '1')     { $sql .= ' AND si.closed_at IS NULL'; }
        if ($q = $request->query('search')) {
            // The same three fields the page used to match in the browser.
            $sql .= ' AND (p.name LIKE ? OR e.name LIKE ? OR t.ticket_number LIKE ?)';
            $like = '%' . $q . '%';
            for ($i = 0; $i < 3; $i++) $params[] = $like;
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

        Response::paginated(array_map([$this, 'format'], $rows), $pagination);
    }

    /** Who is holding what, right now — the question a stores clerk actually asks. */
    public function outstanding(Request $request): void
    {
        $tenantId = Database::tenantId();
        $sql = "SELECT si.employee_id, e.name AS employee_name,
                       si.product_id, p.name AS product_name, si.uom,
                       SUM(si.qty_issued - si.qty_returned - si.qty_consumed) AS outstanding
                  FROM stock_issues si
                  LEFT JOIN employees e ON e.id = si.employee_id AND e.tenant_id = si.tenant_id
                  LEFT JOIN products  p ON p.id = si.product_id  AND p.tenant_id = si.tenant_id
                 WHERE si.tenant_id = ? AND si.closed_at IS NULL";
        $params = [$tenantId];

        if ($ownId = Mptv::scopeToOwnEmployee($request)) {
            $sql .= ' AND si.employee_id = ?';
            $params[] = $ownId;
        }

        // HAVING, not WHERE: the sum is what decides, and a fully-returned issue
        // that nobody closed should not show up as outstanding zero.
        $sql .= " GROUP BY si.employee_id, e.name, si.product_id, p.name, si.uom
                  HAVING outstanding > 0
                  ORDER BY e.name ASC, p.name ASC";

        $rows = Database::fetchAll($sql, $params);
        Response::success(array_map(static fn(array $r): array => [
            'employee_id'   => (int)$r['employee_id'],
            'employee_name' => $r['employee_name'],
            'product_id'    => (int)$r['product_id'],
            'product_name'  => $r['product_name'],
            'uom'           => $r['uom'],
            'outstanding'   => (float)$r['outstanding'],
        ], $rows));
    }

    /**
     * One issue, for its own page.
     *
     * Scoped the same way index() is: a technician may read what they are
     * holding and nothing else. 404 rather than 403 so the refusal does not
     * confirm that somebody else's issue exists.
     */
    public function show(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $row = Database::fetch(self::SELECT_BASE . ' WHERE si.id = ? AND si.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$row) Response::error('Issue not found', 404);

        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId && (int)$row['employee_id'] !== $ownId) {
            Response::error('Issue not found', 404);
        }

        Response::success($this->format($row));
    }

    public function store(Request $request): void
    {
        $body     = $request->body();
        $tenantId = Database::tenantId();

        $productInput = $body['product_id'] ?? null;
        $employeeInput = $body['employee_id'] ?? null;
        if (filter_var($productInput, FILTER_VALIDATE_INT) === false) Response::error('Item must be a positive integer', 422);
        if (filter_var($employeeInput, FILTER_VALIDATE_INT) === false) Response::error('Technician must be a positive integer', 422);
        $productId  = (int)$productInput;
        $employeeId = (int)$employeeInput;

        $qtyInput = $body['qty_issued'] ?? null;
        if (!is_numeric($qtyInput)) Response::error('Quantity must be numeric', 422);
        $qty = (float)$qtyInput;
        if (!is_finite($qty)) Response::error('Quantity must be finite', 422);

        if ($productId  <= 0) Response::error('Item is required', 422);
        if ($employeeId <= 0) Response::error('Technician is required', 422);
        if ($qty <= 0)        Response::error('Quantity must be greater than zero', 422);
        if ($qty > 99_999_999_999.999) Response::error('Quantity exceeds the supported limit', 422);

        $product = Database::fetch('SELECT id, name, unit FROM products WHERE id = ? AND tenant_id = ? LIMIT 1', [$productId, $tenantId]);
        if (!$product) Response::error('Item not found', 404);

        $employee = Database::fetch('SELECT id, status FROM employees WHERE id = ? AND tenant_id = ? LIMIT 1', [$employeeId, $tenantId]);
        if (!$employee) Response::error('Employee not found', 404);
        if ($employee['status'] !== 'active') Response::error('That employee is inactive', 409);

        $ticketInput = $body['ticket_id'] ?? null;
        if ($ticketInput !== null && $ticketInput !== '' && filter_var($ticketInput, FILTER_VALIDATE_INT) === false) {
            Response::error('ticket_id must be a positive integer', 422);
        }
        $ticketId = (int)($ticketInput ?: 0);
        if ($ticketId > 0) {
            $t = Database::fetch('SELECT id FROM tickets WHERE id = ? AND tenant_id = ? LIMIT 1', [$ticketId, $tenantId]);
            if (!$t) Response::error('Ticket not found', 404);
        }

        $issuedAt = trim((string)($body['issued_at'] ?? '')) ?: date('Y-m-d H:i:s');
        $this->validateDateTime($issuedAt, 'issued_at');

        /*
         * Only what is on the shelf can go out.
         *
         * This used to write the issue without looking, so a van could be
         * loaded with stock the store did not have and the shelf count went
         * negative — and two issues of the last unit at the same instant both
         * went through. The product row is locked while the shelf is counted
         * and the issue written, so a second issue waits and then counts what
         * the first one left. Sales confirm under the same rule.
         */
        Database::beginTransaction();
        try {
            Database::fetch('SELECT id FROM products WHERE id = ? AND tenant_id = ? LIMIT 1 FOR UPDATE', [$productId, $tenantId]);
            $onHand = Mptv::onHand($tenantId, $productId);
            if ($qty - $onHand > 1e-9) {
                Database::rollBack();
                $unit = $product['unit'] ?: 'Piece';
                Response::error(
                    $product['name'] . ': only ' . rtrim(rtrim(number_format($onHand, 3, '.', ''), '0'), '.') . ' '
                        . $unit . ' on hand, so ' . rtrim(rtrim(number_format($qty, 3, '.', ''), '0'), '.')
                        . ' cannot be issued. Receive more stock first.',
                    409
                );
            }
            $id = Database::insert('stock_issues', [
                'tenant_id'   => $tenantId,
                'product_id'  => $productId,
                'employee_id' => $employeeId,
                'ticket_id'   => $ticketId > 0 ? $ticketId : null,
                'qty_issued'  => $qty,
                'uom'         => trim((string)($body['uom'] ?? '')) ?: ($product['unit'] ?: 'Piece'),
                'issued_at'   => $issuedAt,
                'notes'       => trim((string)($body['notes'] ?? '')),
            ]);
            Database::commit();
        } catch (\Throwable $e) {
            if (Database::getInstance()->inTransaction()) Database::rollBack();
            throw $e;
        }

        Response::success($this->fetchOne($id, $tenantId), 'Stock issued', 201);
    }

    /**
     * Bring some back, and/or record what was used on the job.
     *
     * Both numbers are additive — a technician returning cable over two visits
     * calls this twice, and each call adds rather than replaces. Replacing would
     * make the second call silently erase the first.
     */
    public function returnStock(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();
        $body     = $request->body();

        $issue = Database::fetch('SELECT * FROM stock_issues WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$issue) Response::error('Issue not found', 404);

        // §5 — index() and outstanding() already narrow the READ to a
        // technician's own issues, but this write took any issue id. A
        // technician could book a colleague's issued stock as consumed, which
        // closes out the material without anyone having to account for it —
        // the one write in this module that can hide shrinkage. 404 rather than
        // 403 so the refusal does not confirm somebody else's issue exists.
        // store() is executive_manager-only, so only the return is reachable
        // here; managers and admins are unscoped and unaffected.
        $ownId = Mptv::scopeToOwnEmployee($request);
        if ($ownId && (int)$issue['employee_id'] !== $ownId) {
            Response::error('Issue not found', 404);
        }

        if (!empty($issue['closed_at'])) Response::error('This issue is already closed.', 409);

        $returnedInput = $body['qty_returned'] ?? 0;
        $consumedInput = $body['qty_consumed'] ?? 0;
        if (!is_numeric($returnedInput) || !is_numeric($consumedInput)) {
            Response::error('Returned and consumed quantities must be numeric', 422);
        }
        $returned = (float)$returnedInput;
        $consumed = (float)$consumedInput;
        if (!is_finite($returned) || !is_finite($consumed)) {
            Response::error('Returned and consumed quantities must be finite', 422);
        }
        if ($returned < 0 || $consumed < 0) Response::error('Quantities cannot be negative', 422);
        if ($returned > 99_999_999_999.999 || $consumed > 99_999_999_999.999) {
            Response::error('Returned or consumed quantity exceeds the supported limit', 422);
        }
        if ($returned === 0.0 && $consumed === 0.0) {
            Response::error('Record a returned quantity, a consumed quantity, or both', 422);
        }

        $newReturned = (float)$issue['qty_returned'] + $returned;
        $newConsumed = (float)$issue['qty_consumed'] + $consumed;
        $issued      = (float)$issue['qty_issued'];

        // The books must never say more came back than went out.
        if ($newReturned + $newConsumed > $issued + 0.0001) {
            Response::error(
                'That would account for ' . rtrim(rtrim(number_format($newReturned + $newConsumed, 3), '0'), '.')
                . ' against ' . rtrim(rtrim(number_format($issued, 3), '0'), '.') . ' issued.',
                422
            );
        }

        $updates = ['qty_returned' => $newReturned, 'qty_consumed' => $newConsumed];
        // Everything accounted for closes the issue automatically — leaving it
        // open at zero outstanding is a row somebody has to tidy up by hand.
        if ($newReturned + $newConsumed >= $issued - 0.0001) {
            $updates['closed_at'] = date('Y-m-d H:i:s');
        }
        if (isset($body['notes'])) $updates['notes'] = trim((string)$body['notes']);

        Database::update('stock_issues', $updates, ['id' => $id, 'tenant_id' => $tenantId]);
        Response::success($this->fetchOne($id, $tenantId), 'Recorded');
    }

    public function destroy(Request $request): void
    {
        $id       = (int)$request->param('id');
        $tenantId = Database::tenantId();

        $issue = Database::fetch('SELECT id, qty_returned, qty_consumed FROM stock_issues WHERE id = ? AND tenant_id = ? LIMIT 1', [$id, $tenantId]);
        if (!$issue) Response::error('Issue not found', 404);
        // Once anything has been recorded against it, deleting destroys history.
        if ((float)$issue['qty_returned'] > 0 || (float)$issue['qty_consumed'] > 0) {
            Response::error('This issue already has returns recorded against it and cannot be deleted.', 409);
        }

        Database::execute('DELETE FROM stock_issues WHERE id = ? AND tenant_id = ?', [$id, $tenantId]);
        Response::success(null, 'Issue removed');
    }

    private function fetchOne(int $id, int $tenantId): array
    {
        $row = Database::fetch(self::SELECT_BASE . ' WHERE si.id = ? AND si.tenant_id = ? LIMIT 1', [$id, $tenantId]);
        return $row ? $this->format($row) : [];
    }

    private function validateDateTime(string $value, string $field): void
    {
        $date = DateTimeImmutable::createFromFormat('!Y-m-d H:i:s', $value);
        if (!$date || $date->format('Y-m-d H:i:s') !== $value) {
            Response::error($field . ' must be a valid YYYY-MM-DD HH:MM:SS value', 422);
        }
    }

    private function format(array $row): array
    {
        $issued   = (float)$row['qty_issued'];
        $returned = (float)$row['qty_returned'];
        $consumed = (float)$row['qty_consumed'];

        return [
            'id'            => (int)$row['id'],
            'product_id'    => (int)$row['product_id'],
            'product_name'  => $row['product_name'] ?? null,
            'product_sku'   => $row['product_sku']  ?? null,
            'employee_id'   => (int)$row['employee_id'],
            'employee_name' => $row['employee_name'] ?? null,
            'ticket_id'     => $row['ticket_id'] !== null ? (int)$row['ticket_id'] : null,
            'ticket_number' => $row['ticket_number'] ?? null,
            'qty_issued'    => $issued,
            'qty_returned'  => $returned,
            'qty_consumed'  => $consumed,
            // Computed here so no caller has to remember the formula.
            'outstanding'   => round($issued - $returned - $consumed, 3),
            'uom'           => $row['uom'],
            'issued_at'     => $row['issued_at'],
            'closed_at'     => $row['closed_at'],
            'is_open'       => empty($row['closed_at']),
            'notes'         => $row['notes'],
        ];
    }
}
